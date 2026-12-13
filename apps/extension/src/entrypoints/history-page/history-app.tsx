import { Skeleton } from "@detour/ui";
import { History } from "lucide-react";
import { useId } from "react";
import { describeExtensionApiError } from "../../lib/extension-api.ts";
import type { HistoryDay } from "../../lib/history.ts";
import { ClearHistoryControl } from "./clear-history-control.tsx";
import { describeDay } from "./history-format.ts";
import { HistoryEntryRow } from "./history-entry-row.tsx";
import { useHistory } from "./use-history.ts";

function HistoryDaySection({ day }: { day: HistoryDay }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="text-sm font-semibold text-fg-muted">
        {describeDay(day.day)}
      </h2>
      <ol className="flex flex-col gap-2">
        {day.entries.map((entry) => (
          <HistoryEntryRow key={entry.id} entry={entry} />
        ))}
      </ol>
    </section>
  );
}

export function HistoryApp() {
  const { data: days, error, isPending } = useHistory();

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-6 bg-canvas p-6 text-fg">
      <header className="flex items-center gap-2">
        <History className="size-5 text-accent" aria-hidden="true" />
        <h1 className="text-2xl font-semibold">History</h1>
      </header>
      {days && days.length > 0 ? <ClearHistoryControl /> : null}
      {isPending ? (
        <>
          <p className="sr-only">Loading your history…</p>
          <Skeleton className="h-16 w-full" />
        </>
      ) : null}
      {days?.length === 0 ? (
        <p className="text-sm text-fg-muted">
          Nothing here yet. Your Requests and setting changes will show up here, day by day.
        </p>
      ) : null}
      {days?.map((day) => (
        <HistoryDaySection key={day.day} day={day} />
      ))}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          Could not load your history. {describeExtensionApiError(error)}
        </p>
      ) : null}
    </main>
  );
}
