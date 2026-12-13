import { err, ok } from "@detour/result";
import { vi } from "vite-plus/test";
import type { Browser } from "wxt/browser";
import { fakeBrowser } from "wxt/testing/fake-browser";

/**
 * Shared state behind the mocked browser adapters (DNR, permissions, alarms, tabs). A test file
 * wires each mock with `vi.mock("./dnr.adapter.ts", () => import("../testing/browser-mocks.ts")
 * .then((m) => m.dnrMock))` and calls `resetBrowserMocks()` in `beforeEach`. This module must not
 * import the code under test: the mocked adapters load it while that code is loading.
 */
export type BrowserMockState = {
  dynamicRules: Browser.declarativeNetRequest.Rule[];
  sessionRules: Browser.declarativeNetRequest.Rule[];
  grantedOrigins: Set<string>;
  alarmWhenMs: number | null;
  openTabs: { readonly id: number; readonly url: string }[];
  injectedTabIds: number[];
  redirectedTabs: { readonly tabId: number; readonly url: string }[];
  failInjection: boolean;
  unreachableTabId: number | null;
  failRedirect: boolean;
  failQuery: boolean;
  failSessionSync: boolean;
  sessionGate: Promise<void> | null;
};

export const mockState: BrowserMockState = {
  dynamicRules: [],
  sessionRules: [],
  grantedOrigins: new Set<string>(),
  alarmWhenMs: null,
  openTabs: [],
  injectedTabIds: [],
  redirectedTabs: [],
  failInjection: false,
  unreachableTabId: null,
  failRedirect: false,
  failQuery: false,
  failSessionSync: false,
  sessionGate: null,
};

export const BLOCKED_PAGE_URL = "chrome-extension://test-id/blocked.html";

type Rules = readonly Browser.declarativeNetRequest.Rule[];

const tabsFailure = (operation: string) =>
  err({ type: "tabs_scripting_failed", operation, cause: "blocked" });

export const dnrMock = {
  getBlockedPageUrl: () => BLOCKED_PAGE_URL,
  syncDynamicRules: vi.fn<(rules: Rules) => Promise<unknown>>(async (rules) => {
    mockState.dynamicRules = [...rules];
    return ok(rules.length);
  }),
  syncSessionRules: vi.fn<(rules: Rules) => Promise<unknown>>(async (rules) => {
    await mockState.sessionGate;
    if (mockState.failSessionSync) {
      return err({ type: "dnr_failed", operation: "updateSessionRules", cause: "quota" });
    }
    mockState.sessionRules = [...rules];
    return ok(rules.length);
  }),
  getDynamicRuleCount: vi.fn<() => Promise<unknown>>(async () => ok(mockState.dynamicRules.length)),
  getSessionRuleCount: vi.fn<() => Promise<unknown>>(async () => ok(mockState.sessionRules.length)),
};

export const permissionsMock = {
  auditSitePermissions: vi.fn<(sites: readonly { readonly domain: string }[]) => Promise<unknown>>(
    async (sites) =>
      ok(
        sites.map((site) => ({
          domain: site.domain,
          hostAccess: mockState.grantedOrigins.has(site.domain) ? "granted" : "revoked",
        })),
      ),
  ),
  removeDomainPermission: vi.fn<(domain: string) => Promise<unknown>>(async () => ok(true)),
};

export const alarmsMock = {
  RECONCILE_ALARM_NAME: "detour:grant-expiry",
  syncReconcileAlarm: vi.fn<(whenMs: number | null) => Promise<unknown>>(async (whenMs) => {
    mockState.alarmWhenMs = whenMs;
    return ok(whenMs);
  }),
  getReconcileAlarmWhenMs: vi.fn<() => Promise<unknown>>(async () => ok(mockState.alarmWhenMs)),
};

export const tabsMock = {
  queryOpenTabs: vi.fn<() => Promise<unknown>>(async () =>
    mockState.failQuery ? tabsFailure("tabs.query") : ok(mockState.openTabs),
  ),
  injectExpiryOverlay: vi.fn<(tabId: number) => Promise<unknown>>(async (tabId) => {
    if (mockState.failInjection || tabId === mockState.unreachableTabId)
      return tabsFailure("scripting.executeScript");
    mockState.injectedTabIds.push(tabId);
    return ok(undefined);
  }),
  redirectTab: vi.fn<(tabId: number, url: string) => Promise<unknown>>(async (tabId, url) => {
    if (mockState.failRedirect || tabId === mockState.unreachableTabId)
      return tabsFailure("tabs.update");
    mockState.redirectedTabs.push({ tabId, url });
    return ok(undefined);
  }),
};

/** Clears mock calls and browser state; `example.com` starts with host access granted. */
export function resetBrowserMocks(): void {
  fakeBrowser.reset();
  vi.clearAllMocks();
  Object.assign(mockState, {
    dynamicRules: [],
    sessionRules: [],
    grantedOrigins: new Set(["example.com"]),
    alarmWhenMs: null,
    openTabs: [],
    injectedTabIds: [],
    redirectedTabs: [],
    failInjection: false,
    unreachableTabId: null,
    failRedirect: false,
    failQuery: false,
    failSessionSync: false,
    sessionGate: null,
  });
}
