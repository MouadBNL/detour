import { err } from "@detour/result";
import { assert, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { syncDynamicRules, syncSessionRules } from "./dnr.adapter.ts";
import { queryOpenTabs } from "./tabs-scripting.adapter.ts";
import { removeDomainPermission } from "./permissions.adapter.ts";
import {
  at,
  contentSender,
  createTestBackground,
  extensionSender,
  storedEvents,
} from "../testing/background-harness.ts";
import {
  alarmsMock,
  dnrMock,
  permissionsMock,
  mockState,
  resetBrowserMocks,
} from "../testing/browser-mocks.ts";
import {
  abortEventWrite,
  freshIdbFactory,
  idbFactoryThatFailsToOpen,
  putRawEvent,
} from "../testing/fake-indexeddb.adapter.ts";
import { DETOUR_DB_NAME } from "./db.adapter.ts";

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

const popup = extensionSender;

function request(background: TestBackground, nowMs: number, minutes = 2, reason = "quick lookup") {
  return background.handleMessage(
    { type: "grant_access", domain: "example.com", durationMinutes: minutes, reason },
    popup(),
    at(nowMs),
  );
}

/** Guards example.com, makes a Request at `requestedAtMs`, and opens a tab on the site. */
async function seedAccessWindow(background: TestBackground, requestedAtMs: number, minutes = 2) {
  await background.handleMessage(
    { type: "add_site", domain: "example.com" },
    popup(),
    at(requestedAtMs - 1),
  );
  const granted = await request(background, requestedAtMs, minutes);
  assert(granted.ok && granted.type === "grant_installed");
  mockState.openTabs = [
    { id: 42, url: "https://sub.example.com/feed" },
    { id: 99, url: "https://other.org/home" },
  ];
  return granted.expiresAtMs;
}

async function statusAt(background: TestBackground, nowMs: number) {
  const reply = await background.handleMessage({ type: "get_status" }, popup(), at(nowMs));
  assert(reply.ok && reply.type === "status");
  return reply.status;
}

function takeExtraTime(background: TestBackground, url: string, nowMs: number) {
  return background.handleMessage({ type: "take_extra_time" }, contentSender(42, url), at(nowMs));
}

function expiryContext(background: TestBackground, url: string, nowMs: number) {
  return background.handleMessage(
    { type: "get_expiry_context" },
    contentSender(42, url),
    at(nowMs),
  );
}

describe("guarding", () => {
  beforeEach(resetBrowserMocks);

  it("blocks an added site and keeps it guarded across a fresh reconcile", async () => {
    const background = createTestBackground();
    const added = await background.handleMessage(
      { type: "add_site", domain: "https://Example.com/feed" },
      extensionSender(),
      at(10_000),
    );
    assert(added.ok && added.type === "status");
    expect(added.status.sites).toEqual([{ domain: "example.com", hostAccess: "granted" }]);
    expect(mockState.dynamicRules).toHaveLength(1);
    expect(mockState.alarmWhenMs).toBeNull();

    mockState.dynamicRules = [];
    const reconciled = await background.reconcile(at(20_000));
    assert(reconciled.ok);
    expect(mockState.dynamicRules[0]?.condition.requestDomains).toEqual(["example.com"]);

    const status = await background.handleMessage(
      { type: "get_status" },
      extensionSender(),
      at(30_000),
    );
    assert(status.ok && status.type === "status");
    expect(status.status.database).toBe("available");
    expect(status.status.state.sites).toEqual([{ domain: "example.com" }]);
  });
});

describe("pause", () => {
  beforeEach(resetBrowserMocks);

  it("lifts every block rule while paused and restores them on resume", async () => {
    const background = createTestBackground();
    const sender = extensionSender();
    await background.handleMessage({ type: "add_site", domain: "example.com" }, sender, at(10_000));

    const paused = await background.handleMessage(
      { type: "set_paused", paused: true },
      sender,
      at(11_000),
    );
    assert(paused.ok && paused.type === "status");
    expect(paused.status.state.paused).toBe(true);
    expect(mockState.dynamicRules).toEqual([]);

    const reconciled = await background.reconcile(at(12_000));
    assert(reconciled.ok);
    expect(reconciled.value.status.state.paused).toBe(true);
    expect(mockState.dynamicRules).toEqual([]);

    await background.handleMessage({ type: "set_paused", paused: false }, sender, at(13_000));
    expect(mockState.dynamicRules).toHaveLength(1);
  });
});

describe("access and expiry", () => {
  beforeEach(resetBrowserMocks);

  it("opens an Access window with a session allow rule and schedules its end", async () => {
    const background = createTestBackground();
    const expiresAtMs = await seedAccessWindow(background, 20_000, 5);
    expect(expiresAtMs).toBe(320_000);
    expect(mockState.sessionRules).toHaveLength(1);
    expect(mockState.sessionRules[0]?.priority).toBe(10);
    expect(mockState.sessionRules[0]?.condition.requestDomains).toEqual(["example.com"]);
    expect(mockState.alarmWhenMs).toBe(320_000);
    expect((await statusAt(background, 30_000)).state.accessWindows).toMatchObject([
      { site: "example.com", reason: "quick lookup", startMs: 20_000, endMs: 320_000 },
    ]);
  });

  it("overlays open tabs when the window ends and falls back to a redirect", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    const overlaid = await background.reconcile(at(150_000));
    assert(overlaid.ok);
    expect(overlaid.value.expiredDomains).toEqual(["example.com"]);
    expect(mockState.sessionRules).toHaveLength(0);
    expect(mockState.injectedTabIds).toEqual([42]);
    expect(overlaid.value.status.state.pendingTabSweeps).toEqual([]);
    expect(mockState.alarmWhenMs).toBeNull();

    await request(background, 160_000, 1, "again");
    mockState.failInjection = true;
    const redirected = await background.reconcile(at(250_000));
    assert(redirected.ok);
    expect(mockState.redirectedTabs).toEqual([
      {
        tabId: 42,
        url: "chrome-extension://test-id/blocked.html?from=detour&url=https%3A%2F%2Fsub.example.com%2Ffeed",
      },
    ]);
  });

  it("gives the end-of-window dialog the ended window's reason and minutes", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    expect(await expiryContext(background, "https://sub.example.com/feed", 100_000)).toEqual({
      ok: true,
      type: "expiry_context",
      context: null,
    });
    await background.reconcile(at(150_000));
    const reply = await expiryContext(background, "https://sub.example.com/feed", 150_000);
    assert(reply.ok && reply.type === "expiry_context");
    expect(reply.context).toMatchObject({
      site: "example.com",
      reason: "quick lookup",
      minutes: 2,
      endedAtMs: 140_000,
      extraTimeAvailable: true,
    });
    expect(await expiryContext(background, "https://other.org/home", 150_000)).toMatchObject({
      context: null,
    });
  });

  it("get_status leaves a past-due window, its rules, alarm and tabs untouched", async () => {
    const factory = freshIdbFactory();
    const background = createTestBackground(factory);
    await seedAccessWindow(background, 20_000);
    const before = await storedEvents(factory);
    vi.clearAllMocks();
    const transactions = vi.spyOn(IDBDatabase.prototype, "transaction");
    const status = await statusAt(background, 150_000);
    expect(transactions.mock.calls.map(([, mode]) => mode)).not.toContain("readwrite");
    transactions.mockRestore();
    expect(status.state.accessWindows).toEqual([]);
    expect(status.state.pendingTabSweeps).toEqual([]);
    expect(status.sessionRuleCount).toBe(1);
    expect(status.dynamicRuleCount).toBe(1);
    expect(status.nextAlarmAtMs).toBe(140_000);
    expect(await storedEvents(factory)).toEqual(before);
    expect(syncDynamicRules).not.toHaveBeenCalled();
    expect(syncSessionRules).not.toHaveBeenCalled();
    expect(alarmsMock.syncReconcileAlarm).not.toHaveBeenCalled();
    expect(queryOpenTabs).not.toHaveBeenCalled();
    expect(mockState.injectedTabIds).toEqual([]);
    expect(mockState.redirectedTabs).toEqual([]);
  });

  it("scopes a subdomain Request to the guarded site and rejects unguarded or invalid input", async () => {
    const background = createTestBackground();
    await background.handleMessage({ type: "add_site", domain: "reddit.com" }, popup(), at(10_000));
    const scoped = await background.handleMessage(
      { type: "grant_access", domain: "old.reddit.com", durationMinutes: 5, reason: "one thread" },
      popup(),
      at(20_000),
    );
    expect(scoped).toMatchObject({ ok: true, type: "grant_installed", domain: "reddit.com" });

    const ask = (domain: string, durationMinutes: number, reason = "r") =>
      background.handleMessage(
        { type: "grant_access", domain, durationMinutes, reason },
        popup(),
        at(20_000),
      );
    expect(await ask("example.org", 5)).toMatchObject({ ok: false, errorType: "site_not_guarded" });
    expect(await ask("reddit.com", 0.1)).toMatchObject({ ok: false, errorType: "invalid_message" });
    expect(await ask("reddit.com", 5, "x".repeat(301))).toMatchObject({
      ok: false,
      errorType: "invalid_message",
    });
  });
});

describe("Extra time", () => {
  beforeEach(resetBrowserMocks);

  it("adds the one-time Extra time to the ended window, once", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    const url = "https://sub.example.com/feed";
    expect(await takeExtraTime(background, url, 100_000)).toMatchObject({
      ok: false,
      errorType: "extra_time_unavailable",
    });
    await background.reconcile(at(150_000));

    expect(await takeExtraTime(background, url, 160_000)).toEqual({
      ok: true,
      type: "extra_time_added",
      domain: "example.com",
      endMs: 280_000,
    });
    expect(mockState.sessionRules).toHaveLength(1);
    expect(mockState.alarmWhenMs).toBe(280_000);
    expect(await takeExtraTime(background, "https://example.com/", 170_000)).toMatchObject({
      ok: false,
      errorType: "extra_time_unavailable",
    });

    mockState.injectedTabIds = [];
    await background.reconcile(at(300_000));
    expect(mockState.sessionRules).toHaveLength(0);
    expect(mockState.injectedTabIds).toEqual([42]);
    const ended = await expiryContext(background, url, 300_000);
    assert(ended.ok && ended.type === "expiry_context");
    // Extra time belongs to the same window: its Request's reason and minutes still apply.
    expect(ended.context).toMatchObject({
      reason: "quick lookup",
      minutes: 2,
      endedAtMs: 280_000,
      extraTimeAvailable: false,
    });
    expect(await takeExtraTime(background, url, 310_000)).toMatchObject({
      errorType: "extra_time_unavailable",
    });
    expect(await takeExtraTime(background, "https://other.org/", 310_000)).toMatchObject({
      errorType: "extra_time_unavailable",
    });
  });

  it("offers Extra time again for the next Request's window", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    await takeExtraTime(background, "https://example.com/", 150_000);
    await request(background, 400_000, 1, "second look");
    const reply = await expiryContext(background, "https://example.com/", 470_000);
    assert(reply.ok && reply.type === "expiry_context");
    expect(reply.context).toMatchObject({ reason: "second look", extraTimeAvailable: true });
  });
});

describe("serialized operations and retries", () => {
  beforeEach(resetBrowserMocks);

  it("serializes a concurrent Request and reconcile so no window is lost", async () => {
    const background = createTestBackground();
    await background.handleMessage(
      { type: "add_site", domain: "example.com" },
      popup(),
      at(10_000),
    );
    const gate = Promise.withResolvers<void>();
    mockState.sessionGate = gate.promise;

    const requesting = request(background, 20_000, 5, "held");
    const reconciling = background.reconcile(at(21_000));
    // The Request is parked in syncSessionRules; reconcile has not started its DNR sync.
    await vi.waitFor(() => expect(vi.mocked(syncDynamicRules)).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(vi.mocked(syncDynamicRules)).toHaveBeenCalledTimes(2);

    gate.resolve();
    const [requested, reconciled] = await Promise.all([requesting, reconciling]);
    expect(requested).toMatchObject({ ok: true, type: "grant_installed" });
    assert(reconciled.ok);
    expect(vi.mocked(syncDynamicRules)).toHaveBeenCalledTimes(3);
    expect(reconciled.value.status.state.accessWindows.map((window) => window.reason)).toEqual([
      "held",
    ]);
    expect(mockState.sessionRules).toHaveLength(1);
  });

  it("rolls back a mutation, the window end and its pending sweep when the initial commit fails", async () => {
    const factory = freshIdbFactory();
    const background = createTestBackground(factory);
    await seedAccessWindow(background, 20_000);
    const before = await storedEvents(factory);
    vi.clearAllMocks();
    abortEventWrite("access_window_ended");
    const added = await background.handleMessage(
      { type: "add_site", domain: "news.org" },
      popup(),
      at(200_000),
    );
    expect(added).toEqual({
      ok: false,
      errorType: "storage_failed",
      message: "Extension database commit failed.",
    });
    expect((await statusAt(background, 200_000)).state).toMatchObject({
      sites: [{ domain: "example.com" }],
      pendingTabSweeps: [],
    });
    expect(await storedEvents(factory)).toEqual(before);
    expect(mockState.alarmWhenMs).toBe(230_000);

    abortEventWrite("access_window_ended");
    const failed = await background.reconcile(at(230_000));
    expect(failed).toMatchObject({
      ok: false,
      error: {
        stage: "initial_commit",
        initialCommitted: false,
        type: "storage_failed",
        operation: "commit",
        cause: { name: "AbortError" },
      },
    });
    expect(syncDynamicRules).not.toHaveBeenCalled();
    expect(syncSessionRules).not.toHaveBeenCalled();
    expect(queryOpenTabs).not.toHaveBeenCalled();
    expect(mockState.alarmWhenMs).toBe(260_000);
  });

  it("reports the dynamic rule failure even when the retry alarm fails", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    const failure = {
      type: "dnr_failed",
      operation: "updateDynamicRules",
      cause: "quota",
    } as const;
    dnrMock.syncDynamicRules.mockResolvedValueOnce(err(failure));
    alarmsMock.syncReconcileAlarm.mockResolvedValueOnce(
      err({ type: "alarm_failed", operation: "create", cause: "unavailable" }),
    );

    expect(await background.reconcile(at(200_000))).toEqual({
      ok: false,
      error: { ...failure, stage: "dynamic_rules", initialCommitted: true },
    });
    expect(alarmsMock.syncReconcileAlarm).toHaveBeenCalledWith(230_000);
    expect(mockState.sessionRules).toHaveLength(1);
    expect(mockState.injectedTabIds).toEqual([]);
  });

  it("recovers a committed window end after session rule failure across a restart", async () => {
    const factory = freshIdbFactory();
    const background = createTestBackground(factory);
    await seedAccessWindow(background, 20_000);
    mockState.failSessionSync = true;
    mockState.dynamicRules = [];
    const failed = await background.reconcile(at(200_000));
    expect(failed).toEqual({
      ok: false,
      error: {
        type: "dnr_failed",
        operation: "updateSessionRules",
        cause: "quota",
        stage: "session_rules",
        initialCommitted: true,
      },
    });
    expect(mockState.dynamicRules).toHaveLength(1);
    expect(mockState.sessionRules).toHaveLength(1);
    expect(mockState.alarmWhenMs).toBe(230_000);
    expect(mockState.injectedTabIds).toEqual([]);
    const restarted = createTestBackground(factory);
    expect((await statusAt(restarted, 210_000)).state.pendingTabSweeps).toEqual(["example.com"]);
    const ends = (await storedEvents(factory)).filter(
      (event) => event.type === "access_window_ended",
    );
    expect(ends).toMatchObject([{ endedAtMs: 140_000, cause: "scheduled" }]);

    mockState.failSessionSync = false;
    const retried = await restarted.reconcile(at(230_000));
    assert(retried.ok);
    expect(retried.value.expiredDomains).toEqual([]);
    expect(retried.value.status.state.pendingTabSweeps).toEqual([]);
    expect(mockState.sessionRules).toHaveLength(0);
    expect(mockState.alarmWhenMs).toBeNull();
    const reply = await expiryContext(restarted, "https://example.com/", 230_000);
    expect(reply).toMatchObject({ context: { endedAtMs: 140_000, extraTimeAvailable: true } });

    assert((await restarted.reconcile(at(250_000))).ok);
    expect(mockState.injectedTabIds).toEqual([42]);
    const events = await storedEvents(factory);
    expect(events.filter((event) => event.type === "access_window_ended")).toEqual(ends);
    expect(events.filter((event) => event.type === "exit_hit")).toMatchObject([
      { requestId: ends[0]?.requestId, via: "dialog", atMs: 230_000 },
    ]);
  });

  it("schedules a retry when the database holds a row it can't read", async () => {
    const factory = freshIdbFactory();
    const background = createTestBackground(factory);
    await seedAccessWindow(background, 20_000);
    await putRawEvent(factory, DETOUR_DB_NAME, { id: "broken", type: "unknown", atMs: 1 });
    mockState.alarmWhenMs = null;

    const failed = await background.reconcile(at(200_000));

    expect(failed).toMatchObject({
      ok: false,
      error: { type: "invalid_row", key: "broken", stage: "read", initialCommitted: false },
    });
    expect(mockState.alarmWhenMs).toBe(230_000);
  });

  it("reports a final alarm failure without replacing it with a retry", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    alarmsMock.syncReconcileAlarm.mockResolvedValueOnce(
      err({ type: "alarm_failed", operation: "clear", cause: "unavailable" }),
    );
    expect(await background.reconcile(at(200_000))).toMatchObject({
      ok: false,
      error: { type: "alarm_failed", stage: "alarm", initialCommitted: true },
    });
    expect(mockState.alarmWhenMs).toBe(140_000);
    expect((await statusAt(background, 200_000)).state.pendingTabSweeps).toEqual([]);
  });

  it("leaves the window alarm intact when the permission audit fails", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    permissionsMock.auditSitePermissions.mockResolvedValueOnce(
      err({ type: "permissions_failed", operation: "contains", cause: "unavailable" }),
    );
    expect(await background.reconcile(at(30_000))).toMatchObject({
      ok: false,
      error: { type: "permissions_failed", stage: "permissions", initialCommitted: true },
    });
    expect(mockState.alarmWhenMs).toBe(140_000);
  });

  it("keeps a pending sweep when tabs.query fails and retries it", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    mockState.failQuery = true;
    const failed = await background.reconcile(at(200_000));
    expect(failed).toEqual({
      ok: false,
      error: {
        type: "tabs_scripting_failed",
        operation: "tabs.query",
        cause: "blocked",
        stage: "tab_query",
        initialCommitted: true,
      },
    });
    expect((await statusAt(background, 200_000)).state.pendingTabSweeps).toEqual(["example.com"]);
    expect(mockState.alarmWhenMs).toBe(230_000);

    mockState.failQuery = false;
    const retried = await background.reconcile(at(230_000));
    assert(retried.ok);
    expect(retried.value.expiredDomains).toEqual([]);
    expect(retried.value.sweptTabIds).toEqual([42]);
    expect(retried.value.status.state.pendingTabSweeps).toEqual([]);
    expect(mockState.alarmWhenMs).toBeNull();
  });

  it("keeps a site pending while its tab can be neither overlaid nor redirected", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000);
    mockState.failInjection = true;
    mockState.failRedirect = true;
    const partial = await background.reconcile(at(200_000));
    assert(partial.ok);
    expect(partial.value.status.state.pendingTabSweeps).toEqual(["example.com"]);
    expect(mockState.alarmWhenMs).toBe(230_000);

    mockState.failInjection = false;
    mockState.failRedirect = false;
    const retried = await background.reconcile(at(230_000));
    assert(retried.ok);
    expect(mockState.injectedTabIds).toEqual([42]);
    expect(retried.value.status.state.pendingTabSweeps).toEqual([]);
  });
});

describe("removing a guarded site", () => {
  beforeEach(resetBrowserMocks);

  it("ends its open Access window early", async () => {
    const background = createTestBackground();
    await seedAccessWindow(background, 20_000, 30);
    const removed = await background.handleMessage(
      { type: "remove_site", domain: "example.com" },
      popup(),
      at(60_000),
    );
    assert(removed.ok && removed.type === "status");
    expect(removed.status.state.accessWindows).toEqual([]);
    expect(mockState.sessionRules).toEqual([]);
    expect(mockState.dynamicRules).toEqual([]);

    // Guarding the site again does not bring back the window, though its end is still ahead.
    await background.handleMessage(
      { type: "add_site", domain: "example.com" },
      popup(),
      at(70_000),
    );
    expect((await statusAt(background, 80_000)).state.accessWindows).toEqual([]);
    expect(mockState.sessionRules).toEqual([]);
    expect(await takeExtraTime(background, "https://example.com/", 2_000_000)).toMatchObject({
      errorType: "extra_time_unavailable",
    });
    expect(await expiryContext(background, "https://example.com/", 2_000_000)).toMatchObject({
      context: null,
    });
  });

  it("releases the host permission unless an overlapping site still needs it", async () => {
    const background = createTestBackground();
    mockState.grantedOrigins.clear();
    const add = (domain: string, nowMs: number) =>
      background.handleMessage({ type: "add_site", domain }, popup(), at(nowMs));
    const added = await add("example.com", 10_000);
    expect(added).toMatchObject({
      status: { sites: [{ domain: "example.com", hostAccess: "revoked" }] },
    });
    await add("sub.example.org", 12_000);
    await add("example.org", 12_000);
    const removed = await background.handleMessage(
      { type: "remove_site", domain: "example.com" },
      popup(),
      at(13_000),
    );
    assert(removed.ok && removed.type === "status");
    expect(removed.status.state.sites.map((site) => site.domain)).toEqual([
      "sub.example.org",
      "example.org",
    ]);
    expect(vi.mocked(removeDomainPermission)).toHaveBeenCalledWith("example.com");

    // example.org's patterns also cover sub.example.org, so its permission is kept.
    await background.handleMessage(
      { type: "remove_site", domain: "example.org" },
      popup(),
      at(14_000),
    );
    expect(vi.mocked(removeDomainPermission)).toHaveBeenCalledTimes(1);
  });
});

describe("database unavailable", () => {
  beforeEach(resetBrowserMocks);

  it("reports the database as unavailable and installs no rules when it cannot open", async () => {
    const background = createTestBackground(await idbFactoryThatFailsToOpen(DETOUR_DB_NAME));
    const added = await background.handleMessage(
      { type: "add_site", domain: "example.com" },
      popup(),
      at(10_000),
    );
    expect(added).toMatchObject({ ok: false, errorType: "database_unavailable" });

    const reconciled = await background.reconcile(at(20_000));
    assert(reconciled.ok);
    expect(reconciled.value.status.database).toBe("unavailable");
    expect(mockState.dynamicRules).toEqual([]);
    expect(mockState.alarmWhenMs).toBeNull();

    const status = await statusAt(background, 30_000);
    expect(status.database).toBe("unavailable");
    expect(status.state.sites).toEqual([]);
    expect(status.dynamicRuleCount).toBe(0);
  });

  it("reports no initial commit if clearing the alarm without a database fails", async () => {
    const background = createTestBackground(await idbFactoryThatFailsToOpen(DETOUR_DB_NAME));
    alarmsMock.syncReconcileAlarm.mockResolvedValueOnce(
      err({ type: "alarm_failed", operation: "clear", cause: "unavailable" }),
    );
    expect(await background.reconcile(at(30_000))).toMatchObject({
      ok: false,
      error: { type: "alarm_failed", stage: "alarm", initialCommitted: false },
    });
  });

  it("removes rules and the alarm left from before when the database can't open", async () => {
    const guarding = createTestBackground();
    await seedAccessWindow(guarding, 20_000, 30);
    expect(mockState.dynamicRules).toHaveLength(1);
    expect(mockState.sessionRules).toHaveLength(1);
    expect(mockState.alarmWhenMs).not.toBeNull();
    const background = createTestBackground(await idbFactoryThatFailsToOpen(DETOUR_DB_NAME));

    const reconciled = await background.reconcile(at(60_000));

    assert(reconciled.ok);
    expect(reconciled.value.status).toMatchObject({
      database: "unavailable",
      dynamicRuleCount: 0,
      sessionRuleCount: 0,
      nextAlarmAtMs: null,
    });
    expect(mockState.dynamicRules).toEqual([]);
    expect(mockState.sessionRules).toEqual([]);
    expect(mockState.alarmWhenMs).toBeNull();
  });
});

describe("install and update", () => {
  beforeEach(resetBrowserMocks);

  it("drops what older versions kept in storage.local and keeps guarding from the database", async () => {
    await fakeBrowser.storage.local.set({
      "detour:guard-state": { sites: [{ domain: "example.com" }], grants: [] },
    });
    const background = createTestBackground();
    await background.handleMessage({ type: "add_site", domain: "news.org" }, popup(), at(10_000));
    mockState.dynamicRules = [];

    const installed = await background.install(at(20_000));

    assert(installed.ok);
    expect(await fakeBrowser.storage.local.get()).toEqual({});
    expect(installed.value.status.state.sites).toEqual([{ domain: "news.org" }]);
    expect(mockState.dynamicRules[0]?.condition.requestDomains).toEqual(["news.org"]);
  });
});

describe("message authorization", () => {
  beforeEach(resetBrowserMocks);

  it("rejects privileged messages from content scripts and foreign senders", async () => {
    const background = createTestBackground();
    const unauthorized = { ok: false, errorType: "unauthorized_sender" };
    const tab = contentSender(7, "https://example.com/page");
    for (const message of [
      { type: "get_status" },
      { type: "set_paused", paused: true },
      { type: "add_site", domain: "example.com" },
      { type: "remove_site", domain: "example.com" },
      { type: "grant_access", domain: "example.com", durationMinutes: 5, reason: "" },
      { type: "reconcile_now" },
    ]) {
      expect(await background.handleMessage(message, tab, at(1_000))).toMatchObject(unauthorized);
    }
    const foreign = { id: "other-extension", url: fakeBrowser.runtime.getURL("/popup.html") };
    expect(
      await background.handleMessage({ type: "get_status" }, foreign, at(1_000)),
    ).toMatchObject(unauthorized);
    expect(
      await background.handleMessage(
        { type: "get_status" },
        { url: "https://example.com/" },
        at(1_000),
      ),
    ).toMatchObject(unauthorized);
  });

  it("derives the follow-up site from the sender tab and redirects it", async () => {
    const background = createTestBackground();
    const reply = await background.handleMessage(
      { type: "submit_follow_up", domain: "evil.com", followUp: "drifted" },
      contentSender(7, "https://www.example.com/page"),
      at(1_000),
    );
    expect(reply).toEqual({
      ok: true,
      type: "follow_up_recorded",
      domain: "www.example.com",
      followUp: "drifted",
    });
    expect(mockState.redirectedTabs).toEqual([
      {
        tabId: 7,
        url: "chrome-extension://test-id/blocked.html?from=detour&url=https%3A%2F%2Fwww.example.com%2Fpage",
      },
    ]);
  });

  it("propagates redirect failure and requires a tab URL", async () => {
    const background = createTestBackground();
    mockState.failRedirect = true;
    expect(
      await background.handleMessage(
        { type: "submit_follow_up", followUp: "got_what_i_came_for" },
        contentSender(7, "https://example.com/"),
        at(1_000),
      ),
    ).toMatchObject({ ok: false, errorType: "tabs_scripting_failed" });
    expect(
      await background.handleMessage(
        { type: "submit_follow_up", followUp: "got_what_i_came_for" },
        popup(),
        at(1_000),
      ),
    ).toMatchObject({ ok: false, errorType: "invalid_sender" });
  });
});
