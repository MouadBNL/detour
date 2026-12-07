import { err, ok, type Result } from "@detour/result";
import { commitChange, readGuardRecords } from "./db.adapter.ts";
import { newEvent } from "./events.ts";
import { findMatchingGuardedSite, normalizeDomain } from "./guard-state.ts";
import type { ReconcileError, StepContext } from "./reconcile.ts";

/**
 * Records a Gate hit on the guarded site covering `rawDomain` and returns its ID, which the Gate
 * sends back with a Request. Only appends to the log: blocking does not change.
 */
export async function recordGateHit(
  ctx: StepContext,
  rawDomain: string,
): Promise<Result<string, ReconcileError>> {
  const host = normalizeDomain(rawDomain);
  if (!host.ok) return host;
  const records = await readGuardRecords(ctx.db);
  if (!records.ok) return records;
  const site = findMatchingGuardedSite(host.value, records.value.settings.guardedSites);
  if (!site) return err({ type: "site_not_guarded", domain: host.value });
  const hit = newEvent(ctx.clock, { type: "gate_hit", site: site.domain });
  const committed = await commitChange(ctx.db, { settings: {}, events: [hit] });
  return committed.ok ? ok(hit.id) : committed;
}
