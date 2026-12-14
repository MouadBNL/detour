import { err, ok, type Err, type Result, type TaggedError } from "@detour/result";
import {
  collectAccessWindows,
  latestWindowFor,
  windowsToEnd,
  type AccessWindow,
} from "./access-windows.ts";
import { syncReconcileAlarm, type AlarmError } from "./alarms.adapter.ts";
import type { Clock } from "./clock.ts";
import {
  commitChange,
  readGuardRecords,
  type DbError,
  type DetourDb,
  type GuardRecords,
  type StoreChange,
} from "./db.adapter.ts";
import { projectDnrRules, type DnrProjection } from "./dnr-projection.ts";
import {
  getBlockedPageUrl,
  syncDynamicRules,
  syncSessionRules,
  type DnrError,
} from "./dnr.adapter.ts";
import { newEvent, type DetourEvent } from "./events.ts";
import { computePendingSweep, sweepTabsForDomains, type SweptDomain } from "./expiry-sweep.ts";
import {
  deriveGuardState,
  EMPTY_GUARD_STATE,
  nextWindowEndMs,
  type GuardState,
} from "./guard-view.ts";
import type { ExpiredTabAction, ExtensionStatus } from "./messages.ts";
import { auditSitePermissions, type PermissionsError } from "./permissions.adapter.ts";
import type { TabsScriptingError } from "./tabs-scripting.adapter.ts";

type RuleError = DnrError & { readonly stage: "dynamic_rules" | "session_rules" };

/**
 * Preserve the tagged error and its cause. Runtime replies still use only the original error fields.
 * initialCommitted covers the first transaction alone. Rule and alarm failures can also happen
 * while releasing guarding without a database.
 */
export type ReconcileError =
  | (DbError & { readonly stage: "read" | "initial_commit"; readonly initialCommitted: false })
  | (DbError & { readonly stage: "sweep_commit"; readonly initialCommitted: true })
  | (RuleError & { readonly initialCommitted: boolean })
  | (TabsScriptingError & { readonly stage: "tab_query"; readonly initialCommitted: true })
  | (AlarmError & { readonly stage: "alarm"; readonly initialCommitted: boolean })
  | (PermissionsError & { readonly stage: "permissions"; readonly initialCommitted: true });

export type ReconcileOptions = {
  readonly expiredAction?: ExpiredTabAction | undefined;
};

/** Success may leave sites in status.state.pendingTabSweeps with a retry scheduled. */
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

async function retryLater(nowMs: number, error: ReconcileError): Promise<Err<ReconcileError>> {
  // Best effort. A failed retry alarm must leave the original error visible.
  await syncReconcileAlarm(nowMs + RETRY_DELAY_MS);
  return err(error);
}

/** Record scheduled ends at the agreed time, even if the background woke late. */
function endWindows(windows: readonly AccessWindow[], clock: Clock) {
  const ended = windowsToEnd(windows, clock.nowMs);
  const events = ended.map((window) =>
    newEvent(clock, {
      type: "access_window_ended",
      site: window.site,
      requestId: window.requestId,
      endedAtMs: window.endMs,
      cause: "scheduled",
    }),
  );
  const expiredDomains = [...new Set(ended.map((window) => window.site))];
  return { events, expiredDomains };
}

function alarmTarget(state: GuardState, nowMs: number): number | null {
  const end = nextWindowEndMs(state);
  if (state.pendingTabSweeps.length === 0) return end;
  const retryAt = nowMs + RETRY_DELAY_MS;
  return end === null ? retryAt : Math.min(end, retryAt);
}

/** One Exit hit on the latest window of each swept site: the user was still on it. */
function exitHits(
  clock: Clock,
  windows: readonly AccessWindow[],
  swept: readonly SweptDomain[],
): readonly DetourEvent[] {
  return swept.flatMap(({ domain, via }) => {
    const window = latestWindowFor(windows, domain);
    if (window === null) return [];
    return [newEvent(clock, { type: "exit_hit", site: domain, requestId: window.requestId, via })];
  });
}

async function installRules(
  rules: DnrProjection,
): Promise<
  Result<{ readonly dynamicRuleCount: number; readonly sessionRuleCount: number }, RuleError>
> {
  const dynamic = await syncDynamicRules(rules.dynamicRules);
  if (!dynamic.ok) return err({ ...dynamic.error, stage: "dynamic_rules" });
  const session = await syncSessionRules(rules.sessionRules);
  if (!session.ok) return err({ ...session.error, stage: "session_rules" });
  return ok({ dynamicRuleCount: dynamic.value, sessionRuleCount: session.value });
}

async function readForReconciliation(
  ctx: StepContext,
): Promise<Result<GuardRecords, ReconcileError>> {
  const stored = await readGuardRecords(ctx.db);
  if (stored.ok) return stored;
  return retryLater(ctx.clock.nowMs, { ...stored.error, stage: "read", initialCommitted: false });
}

/** Recover from committed records alone. Never replay the mutation that prompted a retry. */
export async function reconcile(
  ctx: StepContext,
): Promise<Result<ReconcileResult, ReconcileError>> {
  const stored = await readForReconciliation(ctx);
  if (!stored.ok) return stored;
  return reconcileRecords(ctx, stored.value);
}

/** Only mutations need to compute a change and return an extra value. A rejection needs no retry. */
export async function commitGuardStep<X, E extends TaggedError = never>(
  ctx: StepContext,
  transform: (records: GuardRecords) => Result<GuardStep<X>, E>,
): Promise<Result<ReconcileResult & { readonly extra: X }, ReconcileError | E>> {
  const stored = await readForReconciliation(ctx);
  if (!stored.ok) return stored;
  const step = transform(stored.value);
  if (!step.ok) return step;
  const applied = await reconcileRecords(ctx, stored.value, step.value.change);
  if (!applied.ok) return applied;
  return ok({ ...applied.value, extra: step.value.extra });
}

/** Both entry points run in the serialized background queue, including the browser work. */
async function reconcileRecords(
  ctx: StepContext,
  records: GuardRecords,
  mutation: StoreChange = NO_CHANGE,
): Promise<Result<ReconcileResult, ReconcileError>> {
  const { db, clock } = ctx;
  const { nowMs } = clock;
  const settings = { ...records.settings, ...mutation.settings };
  const windows = collectAccessWindows([...records.events, ...mutation.events]);
  const ending = endWindows(windows, clock);
  const guard = deriveGuardState(settings, windows, nowMs);
  const pendingTabSweeps = computePendingSweep(guard, ending.expiredDomains);

  // First transaction. A restart can resume every pending site from here.
  const initial = await commitChange(db, {
    settings: { ...mutation.settings, pendingTabSweeps },
    events: [...mutation.events, ...ending.events],
  });
  if (!initial.ok) {
    return retryLater(nowMs, {
      ...initial.error,
      stage: "initial_commit",
      initialCommitted: false,
    });
  }

  let state = { ...guard, pendingTabSweeps };
  const blockedPageUrl = getBlockedPageUrl();
  const rules = await installRules(projectDnrRules(state, blockedPageUrl, nowMs));
  if (!rules.ok) return retryLater(nowMs, { ...rules.error, initialCommitted: true });
  const action = ctx.options?.expiredAction ?? "overlay";
  const swept = await sweepTabsForDomains(pendingTabSweeps, blockedPageUrl, action);
  if (!swept.ok) {
    return retryLater(nowMs, { ...swept.error, stage: "tab_query", initialCommitted: true });
  }

  // Second transaction. Only completed sites leave the queue. A redirect may already have
  // moved a tab to the Gate if this write fails, so recovery can miss its Exit hit (ADR 0006).
  const { failedDomains, sweptTabIds, sweptDomains } = swept.value;
  if (failedDomains.length < pendingTabSweeps.length) {
    const persisted = await commitChange(db, {
      settings: { pendingTabSweeps: failedDomains },
      events: exitHits(clock, windows, sweptDomains),
    });
    if (!persisted.ok) {
      return retryLater(nowMs, {
        ...persisted.error,
        stage: "sweep_commit",
        initialCommitted: true,
      });
    }
    state = { ...guard, pendingTabSweeps: failedDomains };
  }

  const nextAlarmAtMs = await syncReconcileAlarm(alarmTarget(state, nowMs));
  if (!nextAlarmAtMs.ok) {
    return err({ ...nextAlarmAtMs.error, stage: "alarm", initialCommitted: true });
  }
  const sites = await auditSitePermissions(state.sites);
  if (!sites.ok) return err({ ...sites.error, stage: "permissions", initialCommitted: true });
  return ok({
    status: {
      database: "available",
      state,
      sites: sites.value,
      ...rules.value,
      nextAlarmAtMs: nextAlarmAtMs.value,
    },
    expiredDomains: ending.expiredDomains,
    sweptTabIds,
  });
}

/**
 * Without a database nothing is guarded: removes every Detour rule and the alarm, which may be
 * left from a time the database could open. A failed removal sets a retry alarm.
 */
export async function releaseGuarding(
  clock: Clock,
): Promise<Result<ReconcileResult, ReconcileError>> {
  const rules = await installRules({ dynamicRules: [], sessionRules: [] });
  if (!rules.ok) return retryLater(clock.nowMs, { ...rules.error, initialCommitted: false });
  const nextAlarmAtMs = await syncReconcileAlarm(null);
  if (!nextAlarmAtMs.ok) {
    return err({ ...nextAlarmAtMs.error, stage: "alarm", initialCommitted: false });
  }
  return ok({
    status: {
      database: "unavailable",
      state: EMPTY_GUARD_STATE,
      sites: [],
      ...rules.value,
      nextAlarmAtMs: nextAlarmAtMs.value,
    },
    expiredDomains: [],
    sweptTabIds: [],
  });
}
