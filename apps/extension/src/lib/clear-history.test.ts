import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Clock } from "./clock.ts";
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

type TestBackground = ReturnType<typeof createTestBackground>;

const MINUTE = 60_000;
const START = Date.UTC(2026, 2, 14, 9, 0);

function send(background: TestBackground, message: unknown, clock: Clock) {
  return background.handleMessage(message, extensionSender(), clock);
}

function guard(background: TestBackground, domain: string, clock: Clock) {
  return send(background, { type: "add_site", domain }, clock);
}

function makeRequest(
  background: TestBackground,
  clock: Clock,
  { domain = "example.com", minutes = 5, reason = "check one thing" } = {},
) {
  return send(
    background,
    { type: "grant_access", domain, durationMinutes: minutes, reason },
    clock,
  );
}

function clearHistory(background: TestBackground, clock: Clock) {
  return send(background, { type: "clear_history" }, clock);
}

/** Each day's entries as `request: <reason>` or `<kind or change>: <site>`, newest first. */
async function outline(background: TestBackground, clock: Clock) {
  const reply = await send(background, { type: "list_history" }, clock);
  assert(reply.ok && reply.type === "history", JSON.stringify(reply));
  return reply.days.flatMap((day) =>
    day.entries.map((entry) => {
      if (entry.kind === "request") return `request: ${entry.reason}`;
      if (entry.kind === "gate_hit") return `gate_hit: ${entry.site}`;
      return `${entry.change}: ${entry.site}`;
    }),
  );
}

async function statusAt(background: TestBackground, clock: Clock) {
  const reply = await send(background, { type: "get_status" }, clock);
  assert(reply.ok && reply.type === "status", JSON.stringify(reply));
  return reply.status;
}

/** Guards two sites, then leaves a finished Access window, a Gate hit no Request followed and an open window. */
async function seedHistory(background: TestBackground) {
  await guard(background, "example.com", at(START));
  await guard(background, "news.org", at(START));
  await makeRequest(background, at(START + MINUTE), { minutes: 2, reason: "one recipe" });
  await background.reconcile(at(START + 4 * MINUTE));
  await send(
    background,
    { type: "record_gate_hit", domain: "example.com" },
    at(START + 5 * MINUTE),
  );
  await makeRequest(background, at(START + 10 * MINUTE), {
    domain: "news.org",
    minutes: 30,
    reason: "headlines",
  });
}

describe("clear history", () => {
  beforeEach(resetBrowserMocks);

  it("stops before deleting history if querying the expired site's tabs fails", async () => {
    const background = createTestBackground();
    await seedHistory(background);
    const now = at(START + 41 * MINUTE);
    const before = await outline(background, now);
    mockState.failQuery = true;

    expect(await clearHistory(background, now)).toEqual({
      ok: false,
      errorType: "tabs_scripting_failed",
      message: "tabs.query failed.",
    });
    expect(await outline(background, now)).toEqual(before);
    expect((await statusAt(background, now)).state.pendingTabSweeps).toEqual(["news.org"]);
    expect(mockState.alarmWhenMs).toBe(now.nowMs + 30_000);
  });

  it("deletes everything but the Access window that is open right now", async () => {
    const background = createTestBackground();
    await seedHistory(background);
    const now = at(START + 15 * MINUTE);

    expect(await clearHistory(background, now)).toEqual({ ok: true, type: "history_cleared" });

    expect(await outline(background, now)).toEqual(["request: headlines"]);
  });

  it("keeps the Gate hit the open Access window's Request was made from", async () => {
    const background = createTestBackground();
    await guard(background, "example.com", at(START));
    const hit = await send(
      background,
      { type: "record_gate_hit", domain: "example.com" },
      at(START + MINUTE),
    );
    assert(hit.ok && hit.type === "gate_hit_recorded", JSON.stringify(hit));
    await send(
      background,
      {
        type: "grant_access",
        domain: "example.com",
        durationMinutes: 30,
        reason: "after the Gate",
        gateHitId: hit.gateHitId,
      },
      at(START + 2 * MINUTE),
    );
    const now = at(START + 5 * MINUTE);

    await clearHistory(background, now);

    const reply = await send(background, { type: "list_history" }, now);
    assert(reply.ok && reply.type === "history", JSON.stringify(reply));
    expect(reply.days.flatMap((day) => day.entries)).toMatchObject([
      { kind: "request", reason: "after the Gate", gateHitAtMs: START + MINUTE },
    ]);
  });

  it("clears with a pending site and preserves active Extra time, its Gate hit and earlier alarm", async () => {
    const background = createTestBackground();
    await guard(background, "example.com", at(START));
    await guard(background, "news.org", at(START));
    const hit = await send(
      background,
      { type: "record_gate_hit", domain: "example.com" },
      at(START + 1_000),
    );
    assert(hit.ok && hit.type === "gate_hit_recorded");
    await send(
      background,
      {
        type: "grant_access",
        domain: "example.com",
        durationMinutes: 2,
        reason: "recipe",
        gateHitId: hit.gateHitId,
      },
      at(START + MINUTE),
    );
    await makeRequest(background, at(START + 2 * MINUTE), { domain: "news.org", minutes: 2 });
    mockState.openTabs = [{ id: 42, url: "https://example.com/" }];
    await background.reconcile(at(START + 3 * MINUTE));
    const extra = await background.handleMessage(
      { type: "take_extra_time" },
      contentSender(42, "https://example.com/"),
      at(START + 3 * MINUTE + 1_000),
    );
    assert(extra.ok && extra.type === "extra_time_added");
    mockState.openTabs.push({ id: 99, url: "https://news.org/" });
    mockState.unreachableTabId = 99;
    const now = at(START + 5 * MINUTE - 10_000);

    expect(await clearHistory(background, now)).toEqual({ ok: true, type: "history_cleared" });
    const reply = await send(background, { type: "list_history" }, now);
    assert(reply.ok && reply.type === "history");
    expect(reply.days.flatMap((day) => day.entries)).toMatchObject([
      {
        kind: "request",
        reason: "recipe",
        open: true,
        gateHitAtMs: START + 1_000,
        extraTimeMinutes: 2,
        exitHits: [{ via: "dialog" }],
      },
    ]);
    const status = await statusAt(background, now);
    expect(status.state.pendingTabSweeps).toEqual(["news.org"]);
    expect(status.state.accessWindows).toMatchObject([{ site: "example.com", endMs: extra.endMs }]);
    expect(mockState.dynamicRules).toHaveLength(2);
    expect(mockState.sessionRules.map((rule) => rule.condition.requestDomains)).toEqual([
      ["example.com"],
    ]);
    expect(mockState.alarmWhenMs).toBe(START + 5 * MINUTE + 1_000);
  });

  it("keeps guarded sites, the open Access window and DNR rules as they were", async () => {
    const background = createTestBackground();
    await seedHistory(background);
    const now = at(START + 15 * MINUTE);
    await background.reconcile(now);
    const before = {
      status: await statusAt(background, now),
      dynamicRules: mockState.dynamicRules,
      sessionRules: mockState.sessionRules,
    };

    await clearHistory(background, now);
    await background.reconcile(now);

    expect({
      status: await statusAt(background, now),
      dynamicRules: mockState.dynamicRules,
      sessionRules: mockState.sessionRules,
    }).toEqual(before);
    expect(before.status.state).toMatchObject({
      paused: false,
      sites: [{ domain: "example.com" }, { domain: "news.org" }],
      accessWindows: [{ site: "news.org", endMs: START + 40 * MINUTE }],
    });
    expect(before.sessionRules).toHaveLength(1);
  });

  it("keeps Detour paused", async () => {
    const background = createTestBackground();
    await seedHistory(background);
    const now = at(START + 15 * MINUTE);
    await send(background, { type: "set_paused", paused: true }, now);
    const before = { status: await statusAt(background, now), rules: mockState.dynamicRules };

    await clearHistory(background, now);
    await background.reconcile(now);

    expect(await statusAt(background, now)).toEqual(before.status);
    expect(before.status.state.paused).toBe(true);
    expect(mockState.dynamicRules).toEqual(before.rules);
  });

  it("still ends a window that ran out just before clearing", async () => {
    const background = createTestBackground();
    await guard(background, "example.com", at(START));
    await makeRequest(background, at(START + MINUTE), { minutes: 2 });
    mockState.openTabs = [{ id: 42, url: "https://example.com/feed" }];

    await clearHistory(background, at(START + 4 * MINUTE));

    expect(mockState.sessionRules).toEqual([]);
    expect(mockState.injectedTabIds).toEqual([42]);
    expect(await outline(background, at(START + 4 * MINUTE))).toEqual([]);
  });

  it("answers only the extension's own pages", async () => {
    const background = createTestBackground();
    await seedHistory(background);

    const reply = await background.handleMessage(
      { type: "clear_history" },
      contentSender(42, "https://example.com/"),
      at(START + 15 * MINUTE),
    );

    expect(reply).toMatchObject({ ok: false, errorType: "unauthorized_sender" });
    expect(await outline(background, at(START + 15 * MINUTE))).toHaveLength(5);
  });
});
