import { Skeleton } from "@detour/ui";
import { Shield } from "lucide-react";
import { describeExtensionApiError } from "../../lib/extension-api.ts";
import { AddSiteForm } from "./add-site-form.tsx";
import { PauseToggle } from "./pause-toggle.tsx";
import { popupViewOf } from "./popup-view.ts";
import { SiteList } from "./site-list.tsx";
import { usePopupStatus } from "./use-popup-queries.ts";

export function PopupApp() {
  const { data: status, error, isPending } = usePopupStatus();
  const view = popupViewOf(status);
  const paused = view.database === "available" && view.status.state.paused;

  return (
    <main className="flex w-80 flex-col gap-3 bg-canvas p-4 text-fg">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Shield className="size-4 text-accent" aria-hidden="true" />
          <h1 className="text-lg font-semibold">Detour</h1>
        </div>
        <div className="flex items-center gap-3">
          {status ? (
            <span className="text-xs text-fg-subtle">{status.dynamicRuleCount} rules</span>
          ) : null}
          <a
            href="/history-page.html"
            target="_blank"
            rel="noreferrer"
            className="text-xs font-medium text-accent underline-offset-2 hover:underline"
          >
            History
          </a>
        </div>
      </header>
      {view.database === "unavailable" ? (
        <p role="alert" className="rounded-lg border border-line bg-surface p-3 text-sm text-fg">
          Detour doesn't work in permanent private browsing. The browser won't let it keep your
          guarded sites, so nothing is guarded here.
        </p>
      ) : (
        <p className="text-sm text-fg-muted">
          {paused
            ? "Detour is paused. Guarded sites open without the Gate."
            : "Active on your guarded sites. Take a breath before you detour."}
        </p>
      )}
      {isPending ? (
        <>
          <p className="sr-only">Loading Detour status…</p>
          <Skeleton className="h-8 w-full" />
        </>
      ) : null}
      {view.database === "available" ? <PauseToggle paused={paused} /> : null}
      {view.database === "unavailable" ? null : <AddSiteForm />}
      {view.database === "available" ? <SiteList sites={view.status.sites} /> : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          Could not load Detour status. {describeExtensionApiError(error)}
        </p>
      ) : null}
    </main>
  );
}
