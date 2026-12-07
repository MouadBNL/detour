import type { HistoryEntry } from "../../lib/history.ts";
import {
  describeRequestOutcome,
  describeSettingChange,
  describeWalkAway,
  formatTimeIn,
} from "./history-format.ts";

function EntryTime({ entry }: { entry: HistoryEntry }) {
  return (
    <time dateTime={new Date(entry.atMs).toISOString()} className="shrink-0 text-xs text-fg-subtle">
      {formatTimeIn(entry.atMs, entry.timeZone)}
    </time>
  );
}

/** One entry of a history day: a Request row, or a setting change or walk-away between rows. */
export function HistoryEntryRow({ entry }: { entry: HistoryEntry }) {
  if (entry.kind !== "request") {
    return (
      <li className="flex items-baseline justify-between gap-3 px-3 py-1.5 text-sm text-fg-muted">
        <span>
          {entry.kind === "walk_away" ? describeWalkAway(entry) : describeSettingChange(entry)}
        </span>
        <EntryTime entry={entry} />
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium text-fg">{entry.site}</span>
        <EntryTime entry={entry} />
      </div>
      <p className="text-sm text-fg">{entry.reason}</p>
      <p className="text-xs text-fg-muted">{describeRequestOutcome(entry)}</p>
    </li>
  );
}
