import { Button } from "@detour/ui";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { describeExtensionApiError } from "../../lib/extension-api.ts";
import { useClearHistory } from "./use-clear-history.ts";

/** "Clear all history", behind an inline confirmation. Open Access windows are kept. */
export function ClearHistoryControl() {
  const [confirming, setConfirming] = useState(false);
  const clear = useClearHistory();
  const failure = clear.data && !clear.data.ok ? clear.data.error : null;

  return (
    <div className="flex flex-col gap-2">
      {confirming ? (
        <div className="flex flex-col gap-2 rounded-md border border-line-strong bg-surface p-3">
          <p className="text-sm">Delete your whole history? This can't be undone.</p>
          <div className="flex gap-2">
            <Button
              variant="danger"
              size="sm"
              pending={clear.isPending}
              onClick={() => clear.mutate()}
            >
              Clear history
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => setConfirming(true)}
        >
          <Trash2 aria-hidden="true" />
          Clear all history
        </Button>
      )}
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          Could not clear your history. {describeExtensionApiError(failure)}
        </p>
      ) : null}
    </div>
  );
}
