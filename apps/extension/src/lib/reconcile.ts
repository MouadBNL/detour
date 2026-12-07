import { ok, type Result } from "@detour/result";
import {
  collectAccessWindows,
  latestWindowFor,
  windowsToEnd,
  type AccessWindow,
} from "./access-windows.ts";
import { getReconcileAlarmWhenMs, syncReconcileAlarm, type AlarmError } from "./alarms.adapter.ts";
import type { Clock } from "./clock.ts";
import {
  commitChange,
  readGuardRecords,
  type DbError,
  type DetourDb,
  type GuardRecords,
  type StoreChange,
} from "./db.adapter.ts";
import { projectDnrRules } from "./dnr-projection.ts";
import {
  getBlockedPageUrl,
  getDynamicRuleCount,
  getSessionRuleCount,
  syncDynamicRules,
  syncSessionRules,
  type DnrError,
} from "./dnr.adapter.ts";
import { newEvent, type DetourEvent } from "./events.ts";
import { computePendingSweep, sweepTabsForDomains, type SweptDomain } from "./expiry-sweep.ts";
import type { DomainError } from "./guard-state.ts";
import {
  deriveGuardState,
  EMPTY_GUARD_STATE,
  nextWindowEndMs,
  type GuardState,
} from "./guard-view.ts";
import type { ExpiredTabAction, ExtensionStatus } from "./messages.ts";
import { auditSitePermissions, type PermissionsError } from "./permissions.adapter.ts";
import type { TabsScriptingError } from "./tabs-scripting.adapter.ts";

export type ReconcileError =
  | DbError
  | DnrError
  | PermissionsError
  | AlarmError
  | TabsScriptingError
  | DomainError
  | { readonly type: "site_not_guarded"; readonly domain: string }
  | { readonly type: "extra_time_unavailable"; readonly domain: string }
  | { readonly type: "invalid_duration"; readonly durationMinutes: number }
  | { readonly type: "reason_too_long"; readonly maxLength: number };

export type ReconcileOptions = {
  readonly expiredAction?: ExpiredTabAction | undefined;
};

export type ReconcileResult = {
  readonly status: ExtensionStatus;
  /** Sites whose Access window was found ended (and recorded) by this step. */
  readonly expiredDomains: readonly string[];
  readonly sweptTabIds: readonly number[];
};

/** Where a background step runs: the open database and the step's clock. */
export type StepContext = {
  readonly db: DetourDb;
  readonly clock: Clock;
  readonly options?: ReconcileOptions;
};

/** What a step writes, plus a value the caller wants back once it is committed and applied. */
export type GuardStep<X> = { readonly change: StoreChange; readonly extra: X };

export const NO_CHANGE: StoreChange = { settings: {}, events: [] };

const RETRY_DELAY_MS = 30_000;

async function scheduleRetry(nowMs: number): Promise<void> {
  // Best effort: if even the alarm fails, the next lifecycle event or message reconciles again.
  await syncReconcileAlarm(nowMs + RETRY_DELAY_MS);
}

function applyChange(records: GuardRecords, change: StoreChange): GuardRecords {
  return {
    settings: { ...records.settings, ...change.settings },
    events: [...records.events, ...change.events],
  };
}

/** Records the end of every window past its end (with Extra time), and queues its tab sweep. */
function endWindows(
  records: GuardRecords,
  clock: Clock,
): { readonly change: StoreChange; readonly endedDomains: readonly string[] } {
  const ended = windowsToEnd(collectAccessWindows(records.events), clock.nowMs);
  const events = ended.map((window) =>
    newEvent(clock, {
      type: "access_window_ended",
      site: window.domain,
      requestId: window.requestId,
      endedAtMs: window.endMs,
      early: false,
    }),
  );
  const endedDomains = [...new Set(ended.map((window) => window.domain))];
  const withEnds = applyChange(records, { settings: {}, events });
  const pendingTabSweeps = computePendingSweep(
    deriveGuardState(withEnds, clock.nowMs),
    endedDomains,
  );
  return { change: { settings: { pendingTabSweeps }, events }, endedDomains };
}

function alarmTarget(state: GuardState, nowMs: number): number | null {
  const end = nextWindowEndMs(state);
  if (state.pendingSweepDomains.length === 0) return end;
  const retryAt = nowMs + RETRY_DELAY_MS;
  return end === null ? retryAt : Math.min(end, retryAt);
}

/** One Exit hit on the latest window of each swept site: the user was still on it. */
function exitHits(
  ctx: StepContext,
  windows: readonly AccessWindow[],
  swept: readonly SweptDomain[],
): readonly DetourEvent[] {
  return swept.flatMap(({ domain, via }) => {
    const window = latestWindowFor(windows, domain);
    if (window === null) return [];
    return [
      newEvent(ctx.clock, { type: "exit_hit", site: domain, requestId: window.requestId, via }),
    ];
  });
}

async function sweepPending(
  ctx: StepContext,
  state: GuardState,
  windows: readonly AccessWindow[],
): Promise<
  Result<{ readonly state: GuardState; readonly sweptTabIds: readonly number[] }, ReconcileError>
> {
  const action = ctx.options?.expiredAction ?? "overlay";
  const swept = await sweepTabsForDomains(state.pendingSweepDomains, getBlockedPageUrl(), action);
  if (!swept.ok) return swept;
  const { failedDomains, sweptTabIds, sweptDomains } = swept.value;
  if (failedDomains.length === state.pendingSweepDomains.length) return ok({ state, sweptTabIds });
  const persisted = await commitChange(ctx.db, {
    settings: { pendingTabSweeps: failedDomains },
    events: exitHits(ctx, windows, sweptDomains),
  });
  if (!persisted.ok) return persisted;
  return ok({ state: { ...state, pendingSweepDomains: failedDomains }, sweptTabIds });
}

/**
 * Applies committed state to the browser: DNR rules, pending tab sweeps, the alarm. On failure
 * a retry alarm is set; the next reconcile rebuilds everything from what is committed.
 */
async function applyGuardState(
  ctx: StepContext,
  committed: { readonly state: GuardState; readonly windows: readonly AccessWindow[] },
  expiredDomains: readonly string[],
): Promise<Result<ReconcileResult, ReconcileError>> {
  const { nowMs } = ctx.clock;
  const projection = projectDnrRules(committed.state, getBlockedPageUrl(), nowMs);
  const dynamicRuleCount = await syncDynamicRules(projection.dynamicRules);
  if (!dynamicRuleCount.ok) {
    await scheduleRetry(nowMs);
    return dynamicRuleCount;
  }
  const sessionRuleCount = await syncSessionRules(projection.sessionRules);
  if (!sessionRuleCount.ok) {
    await scheduleRetry(nowMs);
    return sessionRuleCount;
  }
  const swept = await sweepPending(ctx, committed.state, committed.windows);
  if (!swept.ok) {
    await scheduleRetry(nowMs);
    return swept;
  }
  const state = swept.value.state;
  const nextAlarmAtMs = await syncReconcileAlarm(alarmTarget(state, nowMs));
  if (!nextAlarmAtMs.ok) return nextAlarmAtMs;
  const sites = await auditSitePermissions(state.sites);
  if (!sites.ok) return sites;
  return ok({
    status: {
      database: "available",
      state,
      sites: sites.value,
      dynamicRuleCount: dynamicRuleCount.value,
      sessionRuleCount: sessionRuleCount.value,
      nextAlarmAtMs: nextAlarmAtMs.value,
    },
    expiredDomains,
    sweptTabIds: swept.value.sweptTabIds,
  });
}

/**
 * One background step: read, transform, then commit the change together with the end of every
 * window that is over, in one transaction, and only then apply DNR rules, sweeps and the alarm.
 * A failed read or commit sets a retry alarm, as a failed browser update does. Callers serialize
 * steps (`enqueueBackground`).
 */
export async function commitGuardStep<X>(
  ctx: StepContext,
  transform: (records: GuardRecords) => Result<GuardStep<X>, ReconcileError>,
): Promise<Result<ReconcileResult & { readonly extra: X }, ReconcileError>> {
  const stored = await readGuardRecords(ctx.db);
  if (!stored.ok) {
    await scheduleRetry(ctx.clock.nowMs);
    return stored;
  }
  const step = transform(stored.value);
  if (!step.ok) return step;
  const changed = applyChange(stored.value, step.value.change);
  const ending = endWindows(changed, ctx.clock);
  const committed = await commitChange(ctx.db, {
    settings: { ...step.value.change.settings, ...ending.change.settings },
    events: [...step.value.change.events, ...ending.change.events],
  });
  if (!committed.ok) {
    await scheduleRetry(ctx.clock.nowMs);
    return committed;
  }
  const records = applyChange(changed, ending.change);
  const applied = await applyGuardState(
    ctx,
    {
      state: deriveGuardState(records, ctx.clock.nowMs),
      windows: collectAccessWindows(records.events),
    },
    ending.endedDomains,
  );
  if (!applied.ok) return applied;
  return ok({ ...applied.value, extra: step.value.extra });
}

/** Rebuilds DNR rules, sweeps and the alarm from committed state, recording windows that ended. */
export function reconcile(ctx: StepContext): Promise<Result<ReconcileResult, ReconcileError>> {
  return commitGuardStep(ctx, () => ok({ change: NO_CHANGE, extra: null }));
}

async function readBrowserStatus(
  state: GuardState,
): Promise<Result<Omit<ExtensionStatus, "database">, ReconcileError>> {
  const sites = await auditSitePermissions(state.sites);
  if (!sites.ok) return sites;
  const dynamicRuleCount = await getDynamicRuleCount();
  if (!dynamicRuleCount.ok) return dynamicRuleCount;
  const sessionRuleCount = await getSessionRuleCount();
  if (!sessionRuleCount.ok) return sessionRuleCount;
  const nextAlarmAtMs = await getReconcileAlarmWhenMs();
  if (!nextAlarmAtMs.ok) return nextAlarmAtMs;
  return ok({
    state,
    sites: sites.value,
    dynamicRuleCount: dynamicRuleCount.value,
    sessionRuleCount: sessionRuleCount.value,
    nextAlarmAtMs: nextAlarmAtMs.value,
  });
}

/**
 * Reports status strictly read-only: no writes, DNR updates or tab sweeps. With no database
 * (`db === null`), nothing is guarded and the status says the database is unavailable.
 */
export async function readExtensionStatus(
  db: DetourDb | null,
  clock: Clock,
): Promise<Result<ExtensionStatus, ReconcileError>> {
  if (db === null) {
    const status = await readBrowserStatus(EMPTY_GUARD_STATE);
    return status.ok ? ok({ ...status.value, database: "unavailable" }) : status;
  }
  const records = await readGuardRecords(db);
  if (!records.ok) return records;
  const status = await readBrowserStatus(deriveGuardState(records.value, clock.nowMs));
  return status.ok ? ok({ ...status.value, database: "available" }) : status;
}
