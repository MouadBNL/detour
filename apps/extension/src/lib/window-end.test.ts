import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  at,
  contentSender,
  createTestBackground,
  extensionSender,
} from "../testing/background-harness.ts";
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
async function backgroundWithWindow(reason = "one recipe") {
  const background = createTestBackground();
  await background.handleMessage(
    { type: "add_site", domain: "example.com" },
    extensionSender(),
    at(START - MINUTE),
  );
  const granted = await background.handleMessage(
    { type: "grant_access", domain: "example.com", durationMinutes: 2, reason },
    extensionSender(),
    at(START),
  );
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

  it("records no Exit hit when no tab is open on the site", async () => {
    const background = await backgroundWithWindow();
    mockState.openTabs = [{ id: 99, url: "https://other.org/" }];

    await background.reconcile(at(START + 2 * MINUTE));

    expect(mockState.injectedTabIds).toEqual([]);
    expect(await requestRows(background)).toMatchObject([{ exitHits: [] }]);
  });

  it("records the Exit hit once a tab that could not be gated is retried", async () => {
    const background = await backgroundWithWindow();
    mockState.openTabs = [{ id: 42, url: TAB_URL }];
    mockState.failInjection = true;
    mockState.failRedirect = true;
    await background.reconcile(at(START + 2 * MINUTE));
    expect(await requestRows(background)).toMatchObject([{ exitHits: [] }]);

    mockState.failInjection = false;
    mockState.failRedirect = false;
    await background.reconcile(at(START + 3 * MINUTE));
    await background.reconcile(at(START + 4 * MINUTE));

    expect(await requestRows(background)).toMatchObject([
      { exitHits: [{ atMs: START + 3 * MINUTE, via: "dialog" }] },
    ]);
  });
});
