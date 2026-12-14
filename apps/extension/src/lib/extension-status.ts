import { ok, type Result } from "@detour/result";
import { collectAccessWindows } from "./access-windows.ts";
import { getReconcileAlarmWhenMs, type AlarmError } from "./alarms.adapter.ts";
import type { Clock } from "./clock.ts";
import { readGuardRecords, type DbError, type DetourDb } from "./db.adapter.ts";
import { getDynamicRuleCount, getSessionRuleCount, type DnrError } from "./dnr.adapter.ts";
import { deriveGuardState, EMPTY_GUARD_STATE, type GuardState } from "./guard-view.ts";
import type { ExtensionStatus } from "./messages.ts";
import { auditSitePermissions, type PermissionsError } from "./permissions.adapter.ts";

/** Why the status could not be read. */
type StatusError = DbError | DnrError | PermissionsError | AlarmError;

async function readBrowserStatus(
  state: GuardState,
): Promise<Result<Omit<ExtensionStatus, "database">, StatusError>> {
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
): Promise<Result<ExtensionStatus, StatusError>> {
  if (db === null) {
    const status = await readBrowserStatus(EMPTY_GUARD_STATE);
    return status.ok ? ok({ ...status.value, database: "unavailable" }) : status;
  }
  const records = await readGuardRecords(db);
  if (!records.ok) return records;
  const { settings, events } = records.value;
  const state = deriveGuardState(settings, collectAccessWindows(events), clock.nowMs);
  const status = await readBrowserStatus(state);
  return status.ok ? ok({ ...status.value, database: "available" }) : status;
}
