import { collectAccessWindows, isOpen, type AccessWindow, type ExitHit } from "./access-windows.ts";
import type { DetourEvent } from "./events.ts";
import type { FollowUp } from "./follow-up.ts";

/** Local hour at which a history day starts, as for the Daily limit (GLOSSARY.md). */
const DAY_START_HOUR = 4;

/** The event an entry comes from, and where and when it happened. */
type EntryBase = {
  /** The ID of the event the entry was built from. */
  readonly id: string;
  /** UTC time of that event. */
  readonly atMs: number;
  /** IANA time zone in force when it happened; the entry's day and time are read in it. */
  readonly timeZone: string;
};

/** One Request and what became of its Access window. */
export type RequestHistoryEntry = EntryBase & {
  readonly kind: "request";
  readonly requestId: string;
  readonly site: string;
  readonly reason: string;
  readonly minutes: number;
  readonly decision: "grant";
  /** When the user landed on the Gate this Request was made from, or null when none is recorded. */
  readonly gateHitAtMs: number | null;
  /** When the Access window opened, or null if none was recorded. */
  readonly openedAtMs: number | null;
  /** The Access window is still open at the time the history was read. */
  readonly open: boolean;
  /** Minutes of Extra time added to the window, or null when none was taken. */
  readonly extraTimeMinutes: number | null;
  /** The window ended before its scheduled end because its site was removed. */
  readonly endedEarly: boolean;
  /** Exit hits on the window, oldest first. */
  readonly exitHits: readonly ExitHit[];
  /** The user's Follow-up on the ended window, or null when they never answered. */
  readonly followUp: FollowUp | null;
};

/** A guarded site added or removed, or Detour paused or resumed. */
export type SettingChangeHistoryEntry = EntryBase & {
  readonly kind: "setting_change";
  readonly change: "site_added" | "site_removed" | "paused" | "resumed";
  readonly site: string | null;
};

/** A Gate hit no Request followed: the user walked away from the Gate. */
export type GateHitHistoryEntry = EntryBase & {
  readonly kind: "gate_hit";
  readonly site: string;
};

export type HistoryEntry = RequestHistoryEntry | SettingChangeHistoryEntry | GateHitHistoryEntry;

/** The entries of one day, newest first. A day starts at 4:00 AM in each entry's own zone. */
export type HistoryDay = {
  /** The calendar date the day started on, `YYYY-MM-DD`. */
  readonly day: string;
  readonly entries: readonly HistoryEntry[];
};

type RequestEvent = Extract<DetourEvent, { readonly type: "request" }>;

/** What a Request row is built from besides its own event. */
type RowSources = {
  readonly windows: ReadonlyMap<string, AccessWindow>;
  /** The time of each Gate hit, by its ID. */
  readonly gateHits: ReadonlyMap<string, number>;
  readonly nowMs: number;
};

/** The row of one Request, with what its Access window recorded up to `nowMs`. */
function requestEntry(event: RequestEvent, sources: RowSources): RequestHistoryEntry {
  const window = sources.windows.get(event.requestId);
  return {
    id: event.id,
    atMs: event.atMs,
    timeZone: event.timeZone,
    kind: "request",
    requestId: event.requestId,
    site: event.site,
    reason: event.reason,
    minutes: event.minutes,
    decision: event.decision,
    gateHitAtMs:
      event.gateHitId === undefined ? null : (sources.gateHits.get(event.gateHitId) ?? null),
    openedAtMs: window?.startMs ?? null,
    open: window !== undefined && isOpen(window, sources.nowMs),
    extraTimeMinutes: window?.extraTimeMinutes ?? null,
    endedEarly: window?.earlyEnd === "site_removed",
    exitHits: window?.exitHits ?? [],
    followUp: window?.followUp ?? null,
  };
}

/** The entry an event shows up as, or null for events that only add facts to a Request row. */
function toEntry(event: DetourEvent, sources: RowSources): HistoryEntry | null {
  const time = { id: event.id, atMs: event.atMs, timeZone: event.timeZone };
  let entry: HistoryEntry | null = null;
  switch (event.type) {
    case "gate_hit":
      entry = { ...time, kind: "gate_hit", site: event.site };
      break;
    case "request":
      entry = requestEntry(event, sources);
      break;
    case "setting_changed":
      entry = { ...time, kind: "setting_change", change: event.change, site: event.site ?? null };
      break;
    case "access_window_opened":
    case "extra_time":
    case "access_window_ended":
    case "exit_hit":
    case "follow_up":
      break;
  }
  return entry;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatterFor(timeZone: string): Intl.DateTimeFormat {
  const existing = dateFormatters.get(timeZone);
  if (existing) return existing;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
  });
  dateFormatters.set(timeZone, created);
  return created;
}

function part(parts: readonly Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) {
  return Number(parts.find((item) => item.type === type)?.value);
}

/**
 * The history day `atMs` belongs to in `timeZone`, as `YYYY-MM-DD`: the local calendar date,
 * or the one before when the local time is before 4:00 AM. Uses the wall clock, so a DST change
 * during the night does not move the boundary.
 */
export function historyDayOf(atMs: number, timeZone: string): string {
  const parts = dateFormatterFor(timeZone).formatToParts(atMs);
  const startsPreviousDay = part(parts, "hour") < DAY_START_HOUR ? 1 : 0;
  const date = new Date(
    Date.UTC(part(parts, "year"), part(parts, "month") - 1, part(parts, "day") - startsPreviousDay),
  );
  return date.toISOString().slice(0, 10);
}

function groupByDay(entries: readonly HistoryEntry[]): readonly HistoryDay[] {
  const days = new Map<string, HistoryEntry[]>();
  for (const entry of entries) {
    const day = historyDayOf(entry.atMs, entry.timeZone);
    const list = days.get(day);
    if (list) list.push(entry);
    else days.set(day, [entry]);
  }
  return [...days]
    .map(([day, dayEntries]) => ({ day, entries: dayEntries }))
    .toSorted((a, b) => b.day.localeCompare(a.day));
}

/**
 * The user's history built from the event log at `nowMs`: one row per Request (with its Access
 * window's Extra time, early end, Exit hits, Follow-up and whether it is still open), one entry per
 * setting change and one entry per Gate hit no Request followed, grouped into days,
 * newest day and newest entry first. Order of `events` does not matter.
 */
export function buildHistory(events: readonly DetourEvent[], nowMs: number): readonly HistoryDay[] {
  const sources: RowSources = {
    windows: new Map(collectAccessWindows(events).map((window) => [window.requestId, window])),
    gateHits: new Map(
      events.flatMap((event) => (event.type === "gate_hit" ? [[event.id, event.atMs]] : [])),
    ),
    nowMs,
  };
  const linkedGateHits = new Set(
    events.flatMap((event) =>
      event.type === "request" && event.gateHitId !== undefined ? [event.gateHitId] : [],
    ),
  );
  const entries = events.flatMap((event) => {
    const entry = toEntry(event, sources);
    return entry === null || (entry.kind === "gate_hit" && linkedGateHits.has(entry.id))
      ? []
      : [entry];
  });
  return groupByDay(entries.toSorted((a, b) => b.atMs - a.atMs));
}
