import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Clock } from "./clock.ts";
import {
  at,
  contentSender,
  createTestBackground,
  extensionSender,
} from "../testing/background-harness.ts";
import { resetBrowserMocks } from "../testing/browser-mocks.ts";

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

function guard(background: TestBackground, domain: string, clock: Clock) {
  return background.handleMessage({ type: "add_site", domain }, extensionSender(), clock);
}

function makeRequest(
  background: TestBackground,
  clock: Clock,
  { domain = "example.com", minutes = 5, reason = "check one thing" } = {},
) {
  return background.handleMessage(
    { type: "grant_access", domain, durationMinutes: minutes, reason },
    extensionSender(),
    clock,
  );
}

async function recordGateHit(background: TestBackground, clock: Clock, domain = "example.com") {
  const reply = await background.handleMessage(
    { type: "record_gate_hit", domain },
    extensionSender(),
    clock,
  );
  assert(reply.ok && reply.type === "gate_hit_recorded", JSON.stringify(reply));
  return reply.gateHitId;
}

async function listHistory(background: TestBackground) {
  const reply = await background.handleMessage(
    { type: "list_history" },
    extensionSender(),
    at(Date.UTC(2026, 5, 1)),
  );
  assert(reply.ok && reply.type === "history", JSON.stringify(reply));
  return reply.days;
}

/** Each day as `[day, [entry kind and site or reason, newest first]]`. */
async function outline(background: TestBackground) {
  const days = await listHistory(background);
  return days.map((day) => [
    day.day,
    day.entries.map((entry) => {
      if (entry.kind === "request") return `request: ${entry.reason}`;
      if (entry.kind === "walk_away") return `walk away: ${entry.site}`;
      return `${entry.change}: ${entry.site}`;
    }),
  ]);
}

describe("list history", () => {
  beforeEach(resetBrowserMocks);

  it("groups Requests by day, newest day and newest entry first", async () => {
    const background = createTestBackground();
    // Paris is UTC+1 in mid-March.
    await guard(background, "example.com", at(Date.UTC(2026, 2, 14, 8, 0)));
    await makeRequest(background, at(Date.UTC(2026, 2, 14, 9, 0)), { reason: "first" });
    await makeRequest(background, at(Date.UTC(2026, 2, 14, 18, 0)), { reason: "second" });
    await makeRequest(background, at(Date.UTC(2026, 2, 15, 8, 30)), { reason: "third" });

    expect(await outline(background)).toEqual([
      ["2026-03-15", ["request: third"]],
      ["2026-03-14", ["request: second", "request: first", "site_added: example.com"]],
    ]);
  });

  it("counts an entry just before 4:00 AM as part of the previous day", async () => {
    const background = createTestBackground();
    await guard(background, "example.com", at(Date.UTC(2026, 2, 14, 20, 0)));
    // 03:59 and 04:00 in Paris (UTC+1) on March 15.
    await makeRequest(background, at(Date.UTC(2026, 2, 15, 2, 59)), { reason: "late night" });
    await makeRequest(background, at(Date.UTC(2026, 2, 15, 3, 0)), { reason: "early morning" });

    expect(await outline(background)).toEqual([
      ["2026-03-15", ["request: early morning"]],
      ["2026-03-14", ["request: late night", "site_added: example.com"]],
    ]);
  });

  it("puts each event on the day of the time zone it was written in", async () => {
    const background = createTestBackground();
    await guard(background, "example.com", at(Date.UTC(2026, 2, 10, 12, 0)));
    // 11:00 on March 15 in Tokyo, then 19:30 on March 14 in Los Angeles, half an hour later.
    await makeRequest(background, at(Date.UTC(2026, 2, 15, 2, 0), "Asia/Tokyo"), {
      reason: "in Tokyo",
    });
    await makeRequest(background, at(Date.UTC(2026, 2, 15, 2, 30), "America/Los_Angeles"), {
      reason: "in Los Angeles",
    });

    expect(await outline(background)).toEqual([
      ["2026-03-15", ["request: in Tokyo"]],
      ["2026-03-14", ["request: in Los Angeles"]],
      ["2026-03-10", ["site_added: example.com"]],
    ]);
    const [tokyoDay] = await listHistory(background);
    expect(tokyoDay?.entries[0]).toMatchObject({ timeZone: "Asia/Tokyo" });
  });

  it("shows each Request with its Decision, window, Extra time and early end", async () => {
    const background = createTestBackground();
    const start = Date.UTC(2026, 2, 14, 9, 0);
    await guard(background, "example.com", at(start - MINUTE));
    await guard(background, "news.org", at(start - MINUTE));
    await makeRequest(background, at(start), { minutes: 2, reason: "one recipe" });
    await background.reconcile(at(start + 3 * MINUTE));
    await background.handleMessage(
      { type: "take_extra_time" },
      contentSender(42, "https://example.com/recipes"),
      at(start + 3 * MINUTE),
    );
    await makeRequest(background, at(start + 10 * MINUTE), {
      domain: "news.org",
      minutes: 15,
      reason: "headlines",
    });
    await background.handleMessage(
      { type: "remove_site", domain: "news.org" },
      extensionSender(),
      at(start + 12 * MINUTE),
    );

    const [day] = await listHistory(background);
    const requests = day?.entries.filter((entry) => entry.kind === "request");
    expect(requests).toMatchObject([
      {
        kind: "request",
        site: "news.org",
        reason: "headlines",
        minutes: 15,
        decision: "grant",
        atMs: start + 10 * MINUTE,
        timeZone: "Europe/Paris",
        openedAtMs: start + 10 * MINUTE,
        extraTimeMinutes: null,
        endedEarly: true,
      },
      {
        kind: "request",
        site: "example.com",
        reason: "one recipe",
        minutes: 2,
        decision: "grant",
        atMs: start,
        timeZone: "Europe/Paris",
        openedAtMs: start,
        extraTimeMinutes: 2,
        endedEarly: false,
      },
    ]);
  });

  it("shows a window replaced by a new Request on its site as not ended early", async () => {
    const background = createTestBackground();
    const start = Date.UTC(2026, 2, 14, 9, 0);
    await guard(background, "example.com", at(start - MINUTE));
    await makeRequest(background, at(start), { minutes: 30, reason: "first look" });
    await makeRequest(background, at(start + 5 * MINUTE), { minutes: 5, reason: "second look" });

    const [day] = await listHistory(background);
    expect(day?.entries.filter((entry) => entry.kind === "request")).toMatchObject([
      { reason: "second look", endedEarly: false },
      { reason: "first look", endedEarly: false },
    ]);
  });

  it("marks a Request's window as open until it ends", async () => {
    const background = createTestBackground();
    const start = Date.UTC(2026, 2, 14, 9, 0);
    await guard(background, "example.com", at(start - MINUTE));
    await makeRequest(background, at(start), { minutes: 5, reason: "quick look" });
    const rowAt = async (nowMs: number) => {
      const reply = await background.handleMessage(
        { type: "list_history" },
        extensionSender(),
        at(nowMs),
      );
      assert(reply.ok && reply.type === "history", JSON.stringify(reply));
      return reply.days[0]?.entries.find((entry) => entry.kind === "request");
    };

    expect(await rowAt(start + 4 * MINUTE)).toMatchObject({ open: true, followUp: null });
    expect(await rowAt(start + 5 * MINUTE)).toMatchObject({ open: false, followUp: null });
  });

  it("lists setting changes in time order among the Requests", async () => {
    const background = createTestBackground();
    const start = Date.UTC(2026, 2, 14, 9, 0);
    await guard(background, "example.com", at(start));
    const toggle = (paused: boolean, nowMs: number) =>
      background.handleMessage({ type: "set_paused", paused }, extensionSender(), at(nowMs));
    await toggle(true, start + MINUTE);
    await toggle(false, start + 2 * MINUTE);
    await makeRequest(background, at(start + 3 * MINUTE), { reason: "quick look" });
    await background.handleMessage(
      { type: "remove_site", domain: "example.com" },
      extensionSender(),
      at(start + 30 * MINUTE),
    );

    expect(await outline(background)).toEqual([
      [
        "2026-03-14",
        [
          "site_removed: example.com",
          "request: quick look",
          "resumed: null",
          "paused: null",
          "site_added: example.com",
        ],
      ],
    ]);
  });

  it("shows a Gate hit with no Request as a walk-away entry", async () => {
    const background = createTestBackground();
    const start = Date.UTC(2026, 2, 14, 9, 0);
    await guard(background, "example.com", at(start));
    const gateHitId = await recordGateHit(background, at(start + MINUTE), "www.example.com");
    await makeRequest(background, at(start + 2 * MINUTE), { reason: "without the Gate" });

    expect(await outline(background)).toEqual([
      [
        "2026-03-14",
        ["request: without the Gate", "walk away: example.com", "site_added: example.com"],
      ],
    ]);
    const [day] = await listHistory(background);
    expect(day?.entries[1]).toEqual({
      kind: "walk_away",
      id: gateHitId,
      site: "example.com",
      atMs: start + MINUTE,
      timeZone: "Europe/Paris",
    });
  });

  it("links a Gate hit to the Request that followed it", async () => {
    const background = createTestBackground();
    const start = Date.UTC(2026, 2, 14, 9, 0);
    await guard(background, "example.com", at(start));
    const gateHitId = await recordGateHit(background, at(start + MINUTE));
    await background.handleMessage(
      {
        type: "grant_access",
        domain: "example.com",
        durationMinutes: 5,
        reason: "after the Gate",
        gateHitId,
      },
      extensionSender(),
      at(start + 2 * MINUTE),
    );

    expect(await outline(background)).toEqual([
      ["2026-03-14", ["request: after the Gate", "site_added: example.com"]],
    ]);
    const [day] = await listHistory(background);
    expect(day?.entries[0]).toMatchObject({ kind: "request", gateHitAtMs: start + MINUTE });
  });

  it("records a Gate hit only for a guarded site", async () => {
    const reply = await createTestBackground().handleMessage(
      { type: "record_gate_hit", domain: "example.com" },
      extensionSender(),
      at(1_000),
    );
    expect(reply).toMatchObject({ ok: false, errorType: "site_not_guarded" });
  });

  it("returns no days on a fresh install", async () => {
    expect(await listHistory(createTestBackground())).toEqual([]);
  });

  it.each([{ type: "list_history" }, { type: "record_gate_hit", domain: "example.com" }])(
    "answers $type only from the extension's own pages",
    async (message) => {
      const reply = await createTestBackground().handleMessage(
        message,
        contentSender(42, "https://example.com/"),
        at(1_000),
      );
      expect(reply).toMatchObject({ ok: false, errorType: "unauthorized_sender" });
    },
  );
});
