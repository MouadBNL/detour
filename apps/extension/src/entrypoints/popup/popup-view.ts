import type { ExtensionStatus } from "../../lib/messages.ts";

/**
 * What the popup can offer, decided once from the status: nothing about the database is known
 * yet (still loading, or the load failed), the database is unavailable, or Detour is guarding.
 */
export type PopupView =
  | { readonly database: "unknown" }
  | { readonly database: "unavailable" }
  | { readonly database: "available"; readonly status: ExtensionStatus };

export function popupViewOf(status: ExtensionStatus | undefined): PopupView {
  if (status === undefined) return { database: "unknown" };
  return status.database === "available"
    ? { database: "available", status }
    : { database: "unavailable" };
}
