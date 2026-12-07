import { collectAccessWindows, openAccessWindows } from "./access-windows.ts";
import { formatError } from "./background-errors.ts";
import { deleteEvents, readGuardRecords } from "./db.adapter.ts";
import type { DetourEvent } from "./events.ts";
import type { ExtensionResponse } from "./messages.ts";
import { reconcile, type StepContext } from "./reconcile.ts";

/** The events that belong to an open Access window: its own, and the Gate hit it came from. */
function openWindowEvents(events: readonly DetourEvent[], nowMs: number): Set<string> {
  const open = new Set(
    openAccessWindows(collectAccessWindows(events), nowMs).map((window) => window.requestId),
  );
  const kept = events.filter((event) => "requestId" in event && open.has(event.requestId));
  const gateHitIds = kept.flatMap((event) =>
    event.type === "request" && event.gateHitId !== undefined ? [event.gateHitId] : [],
  );
  return new Set([...kept.map((event) => event.id), ...gateHitIds]);
}

/**
 * Deletes every event except those of the Access windows open right now (with the Gate hit each
 * one's Request was made from). Settings and secrets are untouched, so nothing is unblocked or
 * re-blocked. Windows that are over are recorded (and their tabs swept) first, so clearing never
 * skips the end of a window.
 */
export async function clearHistory(ctx: StepContext): Promise<ExtensionResponse> {
  const reconciled = await reconcile(ctx);
  if (!reconciled.ok) return formatError(reconciled.error);
  const records = await readGuardRecords(ctx.db);
  if (!records.ok) return formatError(records.error);
  const { events } = records.value;
  const kept = openWindowEvents(events, ctx.clock.nowMs);
  const deleted = await deleteEvents(
    ctx.db,
    events.filter((event) => !kept.has(event.id)).map((event) => event.id),
  );
  if (!deleted.ok) return formatError(deleted.error);
  return { ok: true, type: "history_cleared" };
}
