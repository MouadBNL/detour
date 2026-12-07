import type { DetourEvent, ExitHitVia } from "./events.ts";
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

/** The end of the window (or its Extra time) found the user on the site. */
export type ExitHitFact = { readonly atMs: number; readonly via: ExitHitVia };

/** One Request and what became of its Access window. */
export type RequestHistoryEntry = EntryBase & {
  readonly kind: "request";
  readonly requestId: string;
  readonly site: string;
  readonly reason: string;
  readonly minutes: number;
  readonly decision: "grant";
  /** When the Access window opened, or null if none was recorded. */
  readonly openedAtMs: number | null;
  /** Minutes of Extra time added to the window, or null when none was taken. */
  readonly extraTimeMinutes: number | null;
  /** The window ended before its scheduled end because its site was removed. */
  readonly endedEarly: boolean;
  /** Exit hits on the window, oldest first. */
  readonly exitHits: readonly ExitHitFact[];
  /** The user's Follow-up on the ended window, or null when they never answered. */
  readonly followUp: FollowUp | null;
};

/** A guarded site added or removed, or Detour paused or resumed. */
export type SettingChangeHistoryEntry = EntryBase & {
  readonly kind: "setting_change";
  readonly change: "site_added" | "site_removed" | "paused" | "resumed";
  readonly site: string | null;
};

/** A Gate hit no Request followed: the user walked away. */
export type WalkAwayHistoryEntry = EntryBase & {
  readonly kind: "walk_away";
  readonly site: string;
};

export type HistoryEntry = RequestHistoryEntry | SettingChangeHistoryEntry | WalkAwayHistoryEntry;

/** The entries of one day, newest first. A day starts at 4:00 AM in each entry's own zone. */
export type HistoryDay = {
  /** The calendar date the day started on, `YYYY-MM-DD`. */
  readonly day: string;
  readonly entries: readonly HistoryEntry[];
};

type MutableRequestEntry = { -readonly [K in keyof RequestHistoryEntry]: RequestHistoryEntry[K] };

type BuiltEntry = MutableRequestEntry | SettingChangeHistoryEntry | WalkAwayHistoryEntry;

/** Facts about one Access window, gathered before its Request row is known. */
type WindowFacts = {
  openedAtMs: number | null;
  extraTimeMinutes: number | null;
  endedEarly: boolean;
  exitHits: ExitHitFact[];
  followUp: FollowUp | null;
};

function factsFor(facts: Map<string, WindowFacts>, requestId: string): WindowFacts {
  const existing = facts.get(requestId);
  if (existing) return existing;
  const created: WindowFacts = {
    openedAtMs: null,
    extraTimeMinutes: null,
    endedEarly: false,
    exitHits: [],
    followUp: null,
  };
  facts.set(requestId, created);
  return created;
}

function foldWindowEvent(facts: Map<string, WindowFacts>, event: DetourEvent): void {
  switch (event.type) {
    case "access_window_opened":
      factsFor(facts, event.requestId).openedAtMs = event.startMs;
      break;
    case "extra_time": {
      const window = factsFor(facts, event.requestId);
      window.extraTimeMinutes = (window.extraTimeMinutes ?? 0) + event.minutes;
      break;
    }
    case "access_window_ended":
      if (event.cause === "site_removed") factsFor(facts, event.requestId).endedEarly = true;
      break;
    case "exit_hit":
      factsFor(facts, event.requestId).exitHits.push({ atMs: event.atMs, via: event.via });
      break;
    case "follow_up":
      factsFor(facts, event.requestId).followUp = event.followUp;
      break;
    case "gate_hit":
    case "request":
    case "setting_changed":
      break;
  }
}

/** The entry an event shows up as, or null for events that only add facts to a Request row. */
function toEntry(event: DetourEvent): BuiltEntry | null {
  const time = { id: event.id, atMs: event.atMs, timeZone: event.timeZone };
  let entry: BuiltEntry | null = null;
  switch (event.type) {
    case "gate_hit":
      entry = { ...time, kind: "walk_away", site: event.site };
      break;
    case "request":
      entry = {
        ...time,
        kind: "request",
        requestId: event.requestId,
        site: event.site,
        reason: event.reason,
        minutes: event.minutes,
        decision: event.decision,
        openedAtMs: null,
        extraTimeMinutes: null,
        endedEarly: false,
        exitHits: [],
        followUp: null,
      };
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
 * The user's history built from the event log: one row per Request (with its Access window's
 * Extra time, early end, Exit hits and Follow-up), one entry per setting change and one walk-away
 * entry per Gate hit no Request followed, grouped into days, newest day and newest entry first.
 * Order of `events` does not matter.
 */
export function buildHistory(events: readonly DetourEvent[]): readonly HistoryDay[] {
  const facts = new Map<string, WindowFacts>();
  const linkedGateHits = new Set<string>();
  const entries: BuiltEntry[] = [];
  for (const event of events) {
    foldWindowEvent(facts, event);
    if (event.type === "request" && event.gateHitId !== null) linkedGateHits.add(event.gateHitId);
    const entry = toEntry(event);
    if (entry) entries.push(entry);
  }
  for (const entry of entries) {
    if (entry.kind !== "request") continue;
    const window = facts.get(entry.requestId);
    if (window) {
      Object.assign(entry, window, {
        exitHits: window.exitHits.toSorted((a, b) => a.atMs - b.atMs),
      });
    }
  }
  const shown = entries.filter(
    (entry) => entry.kind !== "walk_away" || !linkedGateHits.has(entry.id),
  );
  return groupByDay(shown.toSorted((a, b) => b.atMs - a.atMs));
}
