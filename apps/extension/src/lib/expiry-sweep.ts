import { ok, type Result } from "@detour/result";
import { buildBlockedRedirectUrl } from "./dnr-projection.ts";
import { extractWebHostname, hostnameMatchesDomain } from "./guard-state.ts";
import type { GuardState } from "./guard-view.ts";
import type { ExpiredTabAction } from "./messages.ts";
import {
  injectExpiryOverlay,
  queryOpenTabs,
  redirectTab,
  type OpenTab,
  type TabsScriptingError,
} from "./tabs-scripting.adapter.ts";

export type SweepOutcome = {
  readonly sweptTabIds: readonly number[];
  readonly failedDomains: readonly string[];
};

/** Pending sweeps: guarded domains, without an open Access window, whose tabs still need gating. */
export function computePendingSweep(
  state: GuardState,
  additions: readonly string[],
): readonly string[] {
  if (state.paused) return [];
  const guarded = new Set(state.sites.map((site) => site.domain));
  const open = new Set(state.accessWindows.map((window) => window.site));
  return [...new Set([...state.pendingTabSweeps, ...additions])].filter(
    (domain) => guarded.has(domain) && !open.has(domain),
  );
}

/** Shows the dialog on `tab` (or redirects it to the Gate); false when both fail. */
async function gateTab(
  tab: OpenTab,
  blockedPageUrl: string,
  action: ExpiredTabAction,
): Promise<boolean> {
  if (action === "overlay") {
    const injected = await injectExpiryOverlay(tab.id);
    if (injected.ok) return true;
  }
  const redirected = await redirectTab(tab.id, buildBlockedRedirectUrl(blockedPageUrl, tab.url));
  return redirected.ok;
}

/**
 * Overlays (or redirects) every open tab on `domains`. A domain fails when any of its tabs could be
 * neither overlaid nor redirected; callers keep failed domains pending and retry.
 */
export async function sweepTabsForDomains(
  domains: readonly string[],
  blockedPageUrl: string,
  action: ExpiredTabAction,
): Promise<Result<SweepOutcome, TabsScriptingError>> {
  if (domains.length === 0) return ok({ sweptTabIds: [], failedDomains: [] });
  const openTabs = await queryOpenTabs();
  if (!openTabs.ok) return openTabs;

  const sweptTabIds: number[] = [];
  const failed = new Set<string>();
  for (const tab of openTabs.value) {
    const hostname = extractWebHostname(tab.url);
    if (!hostname) continue;
    const domain = domains.find((candidate) => hostnameMatchesDomain(hostname, candidate));
    if (domain === undefined) continue;
    if (!(await gateTab(tab, blockedPageUrl, action))) {
      failed.add(domain);
      continue;
    }
    sweptTabIds.push(tab.id);
  }
  return ok({ sweptTabIds, failedDomains: [...failed] });
}
