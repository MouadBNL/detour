import { fromPromise, type Result } from "@detour/result";
import { browser } from "wxt/browser";

export type LegacyStorageError = {
  readonly type: "legacy_storage_failed";
  readonly cause: unknown;
};

/**
 * Deletes whatever older versions kept in `storage.local`. Detour keeps nothing there any more
 * (ADR 0005), and that data is dropped rather than migrated.
 */
export function dropLegacyStorage(): Promise<Result<undefined, LegacyStorageError>> {
  return fromPromise(
    async () => {
      await browser.storage.local.clear();
      return undefined;
    },
    (cause): LegacyStorageError => ({ type: "legacy_storage_failed", cause }),
  );
}
