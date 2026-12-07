import { FOLLOW_UP_LABELS } from "../../lib/follow-up.ts";
import type {
  RequestHistoryEntry,
  SettingChangeHistoryEntry,
  WalkAwayHistoryEntry,
} from "../../lib/history.ts";

const DAY_LABEL = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
});

/** "Saturday, March 14, 2026" for the history day `2026-03-14`. */
export function describeDay(day: string): string {
  return DAY_LABEL.format(new Date(`${day}T00:00:00Z`));
}

/** The local time of `atMs` where it happened, like "10:00 AM". */
export function formatTimeIn(atMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(
    atMs,
  );
}

const DECISION_LABELS: Record<RequestHistoryEntry["decision"], string> = {
  grant: "Granted",
};

/**
 * The facts under a Request row: minutes, Decision, when the window opened and how it went,
 * ending with "Open now" while the window is open, then with the Follow-up, or "Unanswered" when
 * a window that ran its course got none.
 */
export function describeRequestOutcome(entry: RequestHistoryEntry): string {
  const facts = [`${String(entry.minutes)} min`, DECISION_LABELS[entry.decision]];
  if (entry.openedAtMs !== null) {
    facts.push(`Opened at ${formatTimeIn(entry.openedAtMs, entry.timeZone)}`);
  }
  if (entry.extraTimeMinutes !== null) {
    facts.push(`+${String(entry.extraTimeMinutes)} min Extra time`);
  }
  if (entry.endedEarly) facts.push("Ended early");
  if (entry.open) facts.push("Open now");
  else if (entry.followUp !== null) facts.push(FOLLOW_UP_LABELS[entry.followUp]);
  else if (!entry.endedEarly) facts.push("Unanswered");
  return facts.join(" · ");
}

const SETTING_CHANGE_LABELS: Record<SettingChangeHistoryEntry["change"], (site: string) => string> =
  {
    site_added: (site) => `Started guarding ${site}`,
    site_removed: (site) => `Stopped guarding ${site}`,
    paused: () => "Paused Detour",
    resumed: () => "Resumed Detour",
  };

/** One line for a setting change, like "Started guarding example.com". */
export function describeSettingChange(entry: SettingChangeHistoryEntry): string {
  return SETTING_CHANGE_LABELS[entry.change](entry.site ?? "a site");
}

/** One line for a Gate hit no Request followed, like "Walked away from example.com". */
export function describeWalkAway(entry: WalkAwayHistoryEntry): string {
  return `Walked away from ${entry.site}`;
}
