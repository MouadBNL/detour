import type { DetourEvent } from "./events.ts";
import { hostnameMatchesDomain } from "./guard-state.ts";

/** One Request's Access window, folded from its events. The Request ID identifies the window. */
export type AccessWindow = {
  readonly requestId: string;
  readonly domain: string;
  readonly reason: string;
  readonly minutes: number;
  readonly startMs: number;
  /** Scheduled end, including any Extra time. */
  readonly endMs: number;
  readonly extraTimeTaken: boolean;
  readonly endedEarly: boolean;
  /** Latest `endedAtMs` recorded for the window, or null when no end has been recorded yet. */
  readonly recordedEndMs: number | null;
};

/** An Access window that is open now: its site is allowed until `endMs`. */
export type OpenAccessWindow = Pick<
  AccessWindow,
  "requestId" | "domain" | "reason" | "startMs" | "endMs"
>;

/** What the end-of-window dialog shows about the window that just ended on its site. */
export type EndedAccessWindow = {
  readonly requestId: string;
  readonly domain: string;
  readonly reason: string;
  readonly minutes: number;
  readonly endedAtMs: number;
  readonly extraTimeAvailable: boolean;
};

type Draft = {
  reason: string | null;
  minutes: number;
  domain: string;
  startMs: number | null;
  endMs: number;
  extraTimeTaken: boolean;
  endedEarly: boolean;
  recordedEndMs: number | null;
};

function draftFor(drafts: Map<string, Draft>, requestId: string, domain: string): Draft {
  const existing = drafts.get(requestId);
  if (existing) return existing;
  const created: Draft = {
    reason: null,
    minutes: 0,
    domain,
    startMs: null,
    endMs: 0,
    extraTimeTaken: false,
    endedEarly: false,
    recordedEndMs: null,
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
      draft.extraTimeTaken = true;
      draft.endMs = Math.max(draft.endMs, event.endMs);
      break;
    case "access_window_ended":
      draft.endedEarly ||= event.early;
      draft.recordedEndMs = Math.max(draft.recordedEndMs ?? 0, event.endedAtMs);
      break;
    case "exit_hit":
    case "follow_up":
      break;
  }
}

/** Every Access window in the log, oldest first. Order of events does not matter. */
export function collectAccessWindows(events: readonly DetourEvent[]): readonly AccessWindow[] {
  const drafts = new Map<string, Draft>();
  for (const event of events) foldEvent(drafts, event);
  const windows: AccessWindow[] = [];
  for (const [requestId, draft] of drafts) {
    if (draft.reason === null || draft.startMs === null) continue;
    windows.push({ ...draft, requestId, reason: draft.reason, startMs: draft.startMs });
  }
  return windows.toSorted((a, b) => a.startMs - b.startMs);
}

/** True while the window allows its site: not ended early and its end (with Extra time) ahead. */
export function isOpen(window: AccessWindow, nowMs: number): boolean {
  return !window.endedEarly && window.endMs > nowMs;
}

/** Windows past their end whose end has not been recorded yet (including after Extra time). */
export function windowsToEnd(
  windows: readonly AccessWindow[],
  nowMs: number,
): readonly AccessWindow[] {
  return windows.filter(
    (window) =>
      !window.endedEarly &&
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
    .map(({ requestId, domain, reason, startMs, endMs }) => ({
      requestId,
      domain,
      reason,
      startMs,
      endMs,
    }));
}

/** The most recent window on `domain`, whatever its state. */
export function latestWindowFor(
  windows: readonly AccessWindow[],
  domain: string,
): AccessWindow | null {
  return windows.findLast((window) => window.domain === domain) ?? null;
}

/** True when the one-time Extra time can still be added to `window` at `nowMs`. */
export function canTakeExtraTime(window: AccessWindow, nowMs: number): boolean {
  return !window.endedEarly && !window.extraTimeTaken && window.endMs <= nowMs;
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
    host === null ? windows : windows.filter((item) => hostnameMatchesDomain(host, item.domain));
  const window = candidates.at(-1);
  if (window === undefined || window.endedEarly || window.endMs > nowMs) return null;
  return {
    requestId: window.requestId,
    domain: window.domain,
    reason: window.reason,
    minutes: window.minutes,
    endedAtMs: window.endMs,
    extraTimeAvailable: canTakeExtraTime(window, nowMs),
  };
}
