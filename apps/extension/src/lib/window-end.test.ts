import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  at,
  contentSender,
  createTestBackground,
  extensionSender,
  storedEvents,
} from "../testing/background-harness.ts";
import { abortEventWrite, freshIdbFactory } from "../testing/fake-indexeddb.adapter.ts";
import { mockState, resetBrowserMocks } from "../testing/browser-mocks.ts";

vi.mock("./dnr.adapter.ts", () => import("../testing/browser-mocks.ts").then((m) => m.dnrMock));
vi.mock("./permissions.adapter.ts", () =>
  import("../testing/browser-mocks.ts").then((m) => m.permissionsMock),
);
vi.mock("./alarms.adapter.ts", () =>
  import("../testing/browser-mocks.ts").then((m) => m.alarmsMock),
);
vi.mock("./tabs-scripting.adapter.ts", () =>
  import("../testing/browser-mocks.ts").then((m) => m.tabsMock),
);

const MINUTE = 60_000;
const START = Date.UTC(2026, 2, 14, 9, 0);
const TAB_URL = "https://www.example.com/recipes";

type TestBackground = ReturnType<typeof createTestBackground>;

/** A background guarding example.com, with a 2-minute Request made at `START`. */
async function backgroundWithWindow(factory = freshIdbFactory()) {
  const background = createTestBackground(factory);
  await background.handleMessage(
    { type: "add_site", domain: "example.com" },
    extensionSender(),
    at(START - MINUTE),
  );
  const granted = await background.handleMessage(
    { type: "grant_access", domain: "example.com", durationMinutes: 2, reason: "one recipe" },
    extensionSender(),
    at(START),
  );
  assert(granted.ok && granted.type === "grant_installed");
  return background;
}

/** Open example.com first, then news.org a minute later. Both expire at the same time. */
async function backgroundWithTwoWindows() {
  const background = await backgroundWithWindow();
  const now = at(START + MINUTE);
  const send = (message: unknown) => background.handleMessage(message, extensionSender(), now);
  assert((await send({ type: "add_site", domain: "news.org" })).ok);
  const granted = await send({
    type: "grant_access",
    domain: "news.org",
    durationMinutes: 1,
    reason: "news",
  });
  assert(granted.ok && granted.type === "grant_installed");
  return background;
}

/** The end-of-window dialog's message from the tab on example.com. */
function fromTab(background: TestBackground, message: unknown, nowMs: number) {
  return background.handleMessage(message, contentSender(42, TAB_URL), at(nowMs));
}

/** The Request rows of the whole history, newest first. */
async function requestRows(background: TestBackground) {
  const reply = await background.handleMessage(
    { type: "list_history" },
    extensionSender(),
    at(START + 60 * MINUTE),
  );
  assert(reply.ok && reply.type === "history", JSON.stringify(reply));
  return reply.days.flatMap((day) => day.entries.filter((entry) => entry.kind === "request"));
}

describe("Request recovery", () => {
  beforeEach(resetBrowserMocks);

  it("rebuilds the allow rule without replaying the saved Request", async () => {
    const factory = freshIdbFactory();
    const background = createTestBackground(factory);
    await background.handleMessage(
      { type: "add_site", domain: "example.com" },
      extensionSender(),
      at(START - MINUTE),
    );
    mockState.failSessionSync = true;
    const reply = await background.handleMessage(
      { type: "grant_access", domain: "example.com", durationMinutes: 5, reason: "one recipe" },
      extensionSender(),
      at(START),
    );
    expect(reply).toEqual({
      ok: false,
      errorType: "dnr_failed",
      message: "DNR updateSessionRules failed.",
    });
    const restarted = createTestBackground(factory);
    expect(await restarted.reconcile(at(START + 30_000))).toMatchObject({
      ok: false,
      error: { stage: "session_rules", initialCommitted: true },
    });
    mockState.failSessionSync = false;
    const recovered = await restarted.handleMessage(
      { type: "reconcile_now" },
      extensionSender(),
      at(START + MINUTE),
    );
    assert(recovered.ok && recovered.type === "status");
    expect(recovered.status.state.accessWindows).toMatchObject([
      { site: "example.com", startMs: START, endMs: START + 5 * MINUTE },
    ]);
    expect(mockState.sessionRules).toHaveLength(1);
    expect(mockState.alarmWhenMs).toBe(START + 5 * MINUTE);
    expect(await requestRows(restarted)).toMatchObject([
      { reason: "one recipe", openedAtMs: START },
    ]);
  });
});

describe("Follow-ups", () => {
  beforeEach(resetBrowserMocks);

  it("records the Follow-up on the Access window that ended, then sends the tab to the Gate", async () => {
    const background = await backgroundWithWindow();
    await background.reconcile(at(START + 2 * MINUTE));

    const reply = await fromTab(
      background,
      { type: "submit_follow_up", followUp: "drifted" },
      START + 3 * MINUTE,
    );

    expect(reply).toEqual({
      ok: true,
      type: "follow_up_recorded",
      domain: "example.com",
      followUp: "drifted",
    });
    expect(mockState.redirectedTabs).toEqual([
      {
        tabId: 42,
        url: "chrome-extension://test-id/blocked.html?from=detour&url=https%3A%2F%2Fwww.example.com%2Frecipes",
      },
    ]);
    expect(await requestRows(background)).toMatchObject([
      { reason: "one recipe", followUp: "drifted" },
    ]);
  });

  it("keeps the first Follow-up when the dialog is answered twice", async () => {
    const background = await backgroundWithWindow();
    await background.reconcile(at(START + 2 * MINUTE));
    const answer = (followUp: string, nowMs: number) =>
      fromTab(background, { type: "submit_follow_up", followUp }, nowMs);

    await answer("not_worth_it", START + 3 * MINUTE);
    expect(await answer("drifted", START + 4 * MINUTE)).toMatchObject({ ok: true });

    expect(await requestRows(background)).toMatchObject([{ followUp: "not_worth_it" }]);
  });

  it("leaves a window without an answer unanswered", async () => {
    const background = await backgroundWithWindow();
    await background.reconcile(at(START + 2 * MINUTE));

    expect(await requestRows(background)).toMatchObject([{ followUp: null }]);
  });
});

describe("Extra time, then the Follow-up", () => {
  beforeEach(resetBrowserMocks);

  it("asks for the Follow-up when Extra time ends and links it to the same window", async () => {
    const background = await backgroundWithWindow();
    mockState.openTabs = [{ id: 42, url: TAB_URL }];
    await background.reconcile(at(START + 2 * MINUTE));
    const added = await fromTab(
      background,
      { type: "take_extra_time" },
      START + 2 * MINUTE + 1_000,
    );
    expect(added).toMatchObject({ ok: true, type: "extra_time_added" });

    mockState.injectedTabIds = [];
    await background.reconcile(at(START + 4 * MINUTE + 1_000));

    expect(mockState.injectedTabIds).toEqual([42]);
    const dialog = await fromTab(
      background,
      { type: "get_expiry_context" },
      START + 4 * MINUTE + 2_000,
    );
    expect(dialog).toMatchObject({
      context: { reason: "one recipe", extraTimeAvailable: false },
    });
    await fromTab(
      background,
      { type: "submit_follow_up", followUp: "got_what_i_came_for" },
      START + 4 * MINUTE + 3_000,
    );
    expect(await requestRows(background)).toMatchObject([
      {
        reason: "one recipe",
        extraTimeMinutes: 2,
        exitHits: [
          { atMs: START + 2 * MINUTE, via: "dialog" },
          { atMs: START + 4 * MINUTE + 1_000, via: "dialog" },
        ],
        followUp: "got_what_i_came_for",
      },
    ]);
  });
});

describe("Exit hits", () => {
  beforeEach(resetBrowserMocks);

  it("records an Exit hit when the window ends on an open tab and the dialog is shown", async () => {
    const background = await backgroundWithWindow();
    mockState.openTabs = [
      { id: 42, url: TAB_URL },
      { id: 43, url: "https://example.com/other" },
      { id: 99, url: "https://other.org/" },
    ];

    await background.reconcile(at(START + 2 * MINUTE + 5_000));

    expect(mockState.injectedTabIds).toEqual([42, 43]);
    expect(await requestRows(background)).toMatchObject([
      { exitHits: [{ atMs: START + 2 * MINUTE + 5_000, via: "dialog" }] },
    ]);
  });

  it("records an Exit hit via a redirect when the dialog can't be injected", async () => {
    const background = await backgroundWithWindow();
    mockState.openTabs = [{ id: 42, url: TAB_URL }];
    mockState.failInjection = true;

    await background.reconcile(at(START + 2 * MINUTE));

    expect(mockState.redirectedTabs.map((tab) => tab.tabId)).toEqual([42]);
    expect(await requestRows(background)).toMatchObject([
      { exitHits: [{ atMs: START + 2 * MINUTE, via: "redirect" }] },
    ]);
  });

  it("retries a failed sweep commit without inventing an Exit hit for a tab already at the Gate", async () => {
    const factory = freshIdbFactory();
    const background = await backgroundWithWindow(factory);
    mockState.openTabs = [{ id: 42, url: TAB_URL }];
    const end = START + 2 * MINUTE;
    const retryAt = end + 30_000;
    abortEventWrite("exit_hit");
    const failed = await background.reconcile(at(end), { expiredAction: "redirect" });
    expect(failed).toMatchObject({
      ok: false,
      error: {
        stage: "sweep_commit",
        initialCommitted: true,
        type: "storage_failed",
        operation: "commit",
        cause: { name: "AbortError" },
      },
    });
    expect(mockState.injectedTabIds).toEqual([]);
    const [redirect] = mockState.redirectedTabs;
    assert(redirect && redirect.tabId === 42);
    expect(mockState.sessionRules).toEqual([]);
    expect(mockState.alarmWhenMs).toBe(retryAt);
    const status = await background.handleMessage(
      { type: "get_status" },
      extensionSender(),
      at(end),
    );
    assert(status.ok && status.type === "status");
    expect(status.status.state.pendingTabSweeps).toEqual(["example.com"]);
    const committed = await storedEvents(factory);
    expect(committed.filter((event) => event.type === "access_window_ended")).toMatchObject([
      { endedAtMs: end },
    ]);
    expect(committed.filter((event) => event.type === "exit_hit")).toEqual([]);

    mockState.openTabs = [{ id: redirect.tabId, url: redirect.url }];
    const retried = await background.reconcile(at(retryAt));
    assert(retried.ok);
    expect(retried.value.sweptTabIds).toEqual([]);
    expect(retried.value.status.state.pendingTabSweeps).toEqual([]);
    expect(mockState.alarmWhenMs).toBeNull();
    expect(await storedEvents(factory)).toEqual(committed);
  });

  it("records no Exit hit when no tab is open on the site", async () => {
    const background = await backgroundWithWindow();
    mockState.openTabs = [{ id: 99, url: "https://other.org/" }];

    await background.reconcile(at(START + 2 * MINUTE));

    expect(mockState.injectedTabIds).toEqual([]);
    expect(await requestRows(background)).toMatchObject([{ exitHits: [] }]);
  });

  it("keeps status consistent with storage when all sites fail in reverse order", async () => {
    const background = await backgroundWithTwoWindows();
    mockState.openTabs = [
      { id: 99, url: "https://news.org/" },
      { id: 42, url: TAB_URL },
    ];
    mockState.failInjection = true;
    mockState.failRedirect = true;
    const now = at(START + 2 * MINUTE);
    const partial = await background.reconcile(now);
    assert(partial.ok);
    const saved = await background.handleMessage({ type: "get_status" }, extensionSender(), now);
    assert(saved.ok && saved.type === "status");
    expect(saved.status.state.pendingTabSweeps).toHaveLength(2);
    expect(partial.value.status).toEqual(saved.status);
  });

  it("keeps the whole site pending for one unreachable tab and completes other sites", async () => {
    const background = await backgroundWithTwoWindows();
    mockState.openTabs = [
      { id: 42, url: TAB_URL },
      { id: 43, url: "https://example.com/other" },
      { id: 99, url: "https://news.org/" },
    ];
    mockState.unreachableTabId = 43;
    const partial = await background.reconcile(at(START + 2 * MINUTE));
    assert(partial.ok);
    expect(partial.value.sweptTabIds).toEqual([42, 99]);
    expect(partial.value.status.state.pendingTabSweeps).toEqual(["example.com"]);
    expect(mockState.alarmWhenMs).toBe(START + 2 * MINUTE + 30_000);
    const initial = await requestRows(background);
    expect(initial.find((row) => row.site === "example.com")?.exitHits).toEqual([]);
    expect(initial.find((row) => row.site === "news.org")?.exitHits).toEqual([
      { atMs: START + 2 * MINUTE, via: "dialog" },
    ]);

    mockState.unreachableTabId = null;
    const retry = await background.reconcile(at(START + 3 * MINUTE));
    assert(retry.ok);
    expect(retry.value.status.state.pendingTabSweeps).toEqual([]);
    assert((await background.reconcile(at(START + 4 * MINUTE))).ok);
    const recovered = await requestRows(background);
    expect(recovered.find((row) => row.site === "example.com")?.exitHits).toEqual([
      { atMs: START + 3 * MINUTE, via: "dialog" },
    ]);
    expect(recovered.find((row) => row.site === "news.org")?.exitHits).toEqual([
      { atMs: START + 2 * MINUTE, via: "dialog" },
    ]);
  });
});
