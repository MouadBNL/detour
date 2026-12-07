import { collectAccessWindows, openAccessWindows } from "./access-windows.ts";
import { formatError } from "./background-errors.ts";
import { deleteEvents, readGuardRecords } from "./db.adapter.ts";
import type { ExtensionResponse } from "./messages.ts";
import { reconcile, type StepContext } from "./reconcile.ts";

/**
 * Deletes every event except those of the Access windows open right now. Settings and secrets
 * are untouched, so nothing is unblocked or re-blocked. Windows that are over are recorded (and
 * their tabs swept) first, so clearing never skips the end of a window.
 */
export async function clearHistory(ctx: StepContext): Promise<ExtensionResponse> {
  const reconciled = await reconcile(ctx);
  if (!reconciled.ok) return formatError(reconciled.error);
  const records = await readGuardRecords(ctx.db);
  if (!records.ok) return formatError(records.error);
  const { events } = records.value;
  const open = new Set(
    openAccessWindows(collectAccessWindows(events), ctx.clock.nowMs).map(
      (window) => window.requestId,
    ),
  );
  const doomed = events.filter((event) => !("requestId" in event) || !open.has(event.requestId));
  const deleted = await deleteEvents(
    ctx.db,
    doomed.map((event) => event.id),
  );
  if (!deleted.ok) return formatError(deleted.error);
  return { ok: true, type: "history_cleared" };
}
