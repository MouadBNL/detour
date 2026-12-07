import {
  collectAccessWindows,
  openAccessWindows,
  type OpenAccessWindow,
} from "./access-windows.ts";
import type { GuardRecords } from "./db.adapter.ts";
import type { GuardedSite } from "./guard-state.ts";

/** What is guarded right now, derived from committed settings and the event log. */
export type GuardState = {
  readonly paused: boolean;
  readonly sites: readonly GuardedSite[];
  readonly accessWindows: readonly OpenAccessWindow[];
  /** Guarded sites whose ended-window tab sweep has not completed yet (retried on reconcile). */
  readonly pendingSweepDomains: readonly string[];
};

/** The guard state nothing has been written for (also used when the database is unavailable). */
export const EMPTY_GUARD_STATE: GuardState = {
  paused: false,
  sites: [],
  accessWindows: [],
  pendingSweepDomains: [],
};

/** Guarded sites, pause, open Access windows (from the log) and pending sweeps at `nowMs`. */
export function deriveGuardState(records: GuardRecords, nowMs: number): GuardState {
  return {
    paused: records.settings.paused,
    sites: records.settings.guardedSites,
    accessWindows: openAccessWindows(collectAccessWindows(records.events), nowMs),
    pendingSweepDomains: records.settings.pendingTabSweeps,
  };
}

/** The earliest end among open Access windows, or null when none is open. */
export function nextWindowEndMs(state: GuardState): number | null {
  let earliest: number | null = null;
  for (const window of state.accessWindows) {
    if (earliest === null || window.endMs < earliest) earliest = window.endMs;
  }
  return earliest;
}
