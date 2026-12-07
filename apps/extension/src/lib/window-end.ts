import { ok, type Result } from "@detour/result";
import { collectAccessWindows, endedWindowContext } from "./access-windows.ts";
import { commitChange, readGuardRecords } from "./db.adapter.ts";
import { newEvent } from "./events.ts";
import type { FollowUp } from "./follow-up.ts";
import type { ReconcileError, StepContext } from "./reconcile.ts";

/**
 * Records `followUp` on the Access window that ended on the site covering `senderHost`, unless
 * that window already has one. Returns the window's site, or null when no ended window matches
 * (nothing is recorded then). A Follow-up changes no guard state, so no rules are reapplied.
 */
export async function recordFollowUp(
  ctx: StepContext,
  senderHost: string,
  followUp: FollowUp,
): Promise<Result<string | null, ReconcileError>> {
  const records = await readGuardRecords(ctx.db);
  if (!records.ok) return records;
  const { events } = records.value;
  const ended = endedWindowContext(collectAccessWindows(events), senderHost, ctx.clock.nowMs);
  if (ended === null) return ok(null);
  const answered = events.some(
    (event) => event.type === "follow_up" && event.requestId === ended.requestId,
  );
  if (answered) return ok(ended.domain);
  const committed = await commitChange(ctx.db, {
    settings: {},
    events: [
      newEvent(ctx.clock, {
        type: "follow_up",
        site: ended.domain,
        requestId: ended.requestId,
        followUp,
      }),
    ],
  });
  return committed.ok ? ok(ended.domain) : committed;
}
