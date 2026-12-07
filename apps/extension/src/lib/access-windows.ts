import type { DetourEvent, ExitHitVia, WindowEndCause } from "./events.ts";
import type { FollowUp } from "./follow-up.ts";
import { hostnameMatchesDomain } from "./guard-state.ts";

/** Why an Access window ended before its scheduled end. */
type EarlyEnd = Exclude<WindowEndCause, "scheduled">;

/** The end of the window (or its Extra time) found the user on the site. */
export type ExitHit = { readonly atMs: number; readonly via: ExitHitVia };

/**
 * One Request's Access window and everything recorded about it, folded from its events. The
 * Request ID identifies the window.
 */
export type AccessWindow = {
  readonly requestId: string;
  /** The guarded site the window opens. */
  readonly site: string;
  readonly reason: string;
  readonly minutes: number;
  readonly startMs: number;
  /** Scheduled end, including any Extra time. */
  readonly endMs: number;
  /** Minutes of Extra time added to the window, or null when none was taken. */
  readonly extraTimeMinutes: number | null;
  /** Why the window ended before its scheduled end, or null when it did not. */
  readonly earlyEnd: EarlyEnd | null;
  /** Latest `endedAtMs` recorded for the window, or null when no end has been recorded yet. */
  readonly recordedEndMs: number | null;
  /** Exit hits on the window, oldest first. */
  readonly exitHits: readonly ExitHit[];
  /** The user's Follow-up on the ended window, or null when they never answered. */
  readonly followUp: FollowUp | null;
};

/** An Access window that is open now: its site is allowed until `endMs`. */
export type OpenAccessWindow = Pick<
  AccessWindow,
  "requestId" | "site" | "reason" | "startMs" | "endMs"
>;

/** What the end-of-window dialog shows about the window that just ended on its site. */
export type EndedAccessWindow = {
  readonly requestId: string;
  /** The guarded site the window opens. */
  readonly site: string;
  readonly reason: string;
  readonly minutes: number;
  readonly endedAtMs: number;
  readonly extraTimeAvailable: boolean;
};

/** A window being folded: its Request or opening may not have been seen yet. */
type Draft = {
  requestId: string;
  site: string;
  reason: string | null;
  minutes: number;
  startMs: number | null;
  endMs: number;
  extraTimeMinutes: number | null;
  earlyEnd: EarlyEnd | null;
  recordedEndMs: number | null;
  exitHits: ExitHit[];
  followUp: FollowUp | null;
};

function draftFor(drafts: Map<string, Draft>, requestId: string, site: string): Draft {
  const existing = drafts.get(requestId);
  if (existing) return existing;
  const created: Draft = {
    requestId,
    site,
    reason: null,
    minutes: 0,
    startMs: null,
    endMs: 0,
    extraTimeMinutes: null,
    earlyEnd: null,
    recordedEndMs: null,
    exitHits: [],
    followUp: null,
  };
  drafts.set(requestId, created);
  return created;
}

function foldEvent(drafts: Map<string, Draft>, event: DetourEvent): void {
  if (event.type === "setting_changed" || event.type === "gate_hit") return;
  const draft = draftFor(drafts, event.requestId, event.site);
  switch (event.type) {
    case "request":
      draft.reason = event.reason;
      draft.minutes = event.minutes;
      break;
    case "access_window_opened":
      draft.startMs = event.startMs;
      draft.endMs = Math.max(draft.endMs, event.endMs);
      break;
    case "extra_time":
      draft.extraTimeMinutes = (draft.extraTimeMinutes ?? 0) + event.minutes;
      draft.endMs = Math.max(draft.endMs, event.endMs);
      break;
    case "access_window_ended":
      if (event.cause !== "scheduled") draft.earlyEnd ??= event.cause;
      draft.recordedEndMs = Math.max(draft.recordedEndMs ?? 0, event.endedAtMs);
      break;
    case "exit_hit":
      draft.exitHits.push({ atMs: event.atMs, via: event.via });
      break;
    case "follow_up":
      draft.followUp = event.followUp;
      break;
  }
}

/** Every Access window in the log, oldest first. Order of events does not matter. */
export function collectAccessWindows(events: readonly DetourEvent[]): readonly AccessWindow[] {
  const drafts = new Map<string, Draft>();
  for (const event of events) foldEvent(drafts, event);
  const windows: AccessWindow[] = [];
  for (const draft of drafts.values()) {
    const { reason, startMs } = draft;
    if (reason === null || startMs === null) continue;
    const exitHits = draft.exitHits.toSorted((a, b) => a.atMs - b.atMs);
    windows.push({ ...draft, reason, startMs, exitHits });
  }
  return windows.toSorted((a, b) => a.startMs - b.startMs);
}

/** True while the window allows its site: not ended early and its end (with Extra time) ahead. */
export function isOpen(window: AccessWindow, nowMs: number): boolean {
  return window.earlyEnd === null && window.endMs > nowMs;
}

/** Windows past their end whose end has not been recorded yet (including after Extra time). */
export function windowsToEnd(
  windows: readonly AccessWindow[],
  nowMs: number,
): readonly AccessWindow[] {
  return windows.filter(
    (window) =>
      window.earlyEnd === null &&
      window.endMs <= nowMs &&
      (window.recordedEndMs === null || window.recordedEndMs < window.endMs),
  );
}

/** The open Access windows, one per site at most. */
export function openAccessWindows(
  windows: readonly AccessWindow[],
  nowMs: number,
): readonly OpenAccessWindow[] {
  return windows
    .filter((window) => isOpen(window, nowMs))
    .map(({ requestId, site, reason, startMs, endMs }) => ({
      requestId,
      site,
      reason,
      startMs,
      endMs,
    }));
}

/** The most recent window on `site`, whatever its state. */
export function latestWindowFor(
  windows: readonly AccessWindow[],
  site: string,
): AccessWindow | null {
  return windows.findLast((window) => window.site === site) ?? null;
}

/** True when the one-time Extra time can still be added to `window` at `nowMs`. */
export function canTakeExtraTime(window: AccessWindow, nowMs: number): boolean {
  return window.earlyEnd === null && window.extraTimeMinutes === null && window.endMs <= nowMs;
}

/**
 * The context of the end-of-window dialog for a tab on `host`: the latest window on a site
 * covering `host`, once it has ended on time. Without a host, the latest such window anywhere.
 */
export function endedWindowContext(
  windows: readonly AccessWindow[],
  host: string | null,
  nowMs: number,
): EndedAccessWindow | null {
  const candidates =
    host === null ? windows : windows.filter((item) => hostnameMatchesDomain(host, item.site));
  const window = candidates.at(-1);
  if (window === undefined || window.earlyEnd !== null || window.endMs > nowMs) return null;
  return {
    requestId: window.requestId,
    site: window.site,
    reason: window.reason,
    minutes: window.minutes,
    endedAtMs: window.endMs,
    extraTimeAvailable: canTakeExtraTime(window, nowMs),
  };
}
