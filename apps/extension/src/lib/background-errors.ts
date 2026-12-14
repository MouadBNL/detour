import type { Result } from "@detour/result";
import type { AlarmError } from "./alarms.adapter.ts";
import type { DbError } from "./db.adapter.ts";
import type { DnrError } from "./dnr.adapter.ts";
import type { DomainError } from "./guard-state.ts";
import type { PermissionsError } from "./permissions.adapter.ts";
import type { TabsScriptingError } from "./tabs-scripting.adapter.ts";

/** A Request or Gate hit names a site that is not guarded. */
export type SiteNotGuardedError = { readonly type: "site_not_guarded"; readonly domain: string };

/** The window that ended on `domain` can't take the one-time Extra time (any more). */
export type ExtraTimeUnavailableError = {
  readonly type: "extra_time_unavailable";
  readonly domain: string;
};

export type InvalidDurationError = {
  readonly type: "invalid_duration";
  readonly durationMinutes: number;
};

export type ReasonTooLongError = { readonly type: "reason_too_long"; readonly maxLength: number };

/** Every failure a background operation returns as a value. */
export type BackgroundError =
  | DbError
  | DnrError
  | PermissionsError
  | AlarmError
  | TabsScriptingError
  | DomainError
  | SiteNotGuardedError
  | ExtraTimeUnavailableError
  | InvalidDurationError
  | ReasonTooLongError;

/** Why the background refused a message before any operation ran, or failed unexpectedly. */
type MessageRefusal =
  | "invalid_message"
  | "unauthorized_sender"
  | "invalid_sender"
  | "internal_error";

/** The `errorType` of a failed reply: one tag per kind of background failure. */
export type BackgroundErrorType = BackgroundError["type"] | MessageRefusal;

/** The reply to a message that failed. */
export type ExtensionFailure = {
  readonly ok: false;
  readonly errorType: BackgroundErrorType;
  readonly message: string;
};

function describeError(error: BackgroundError): string {
  let message: string;
  switch (error.type) {
    case "database_unavailable":
      message = "Detour can't open its database, so it can't guard sites here.";
      break;
    case "storage_failed":
      message = `Extension database ${error.operation} failed.`;
      break;
    case "invalid_row":
      message = `Detour found an unreadable ${error.store} entry in its database.`;
      break;
    case "dnr_failed":
      message = `DNR ${error.operation} failed.`;
      break;
    case "permissions_failed":
      message = `Permissions ${error.operation} failed.`;
      break;
    case "alarm_failed":
      message = `Alarms ${error.operation} failed.`;
      break;
    case "tabs_scripting_failed":
      message = `${error.operation} failed.`;
      break;
    case "invalid_domain":
      message = `Invalid domain: ${error.raw}`;
      break;
    case "site_not_guarded":
      message = `${error.domain} is not on your guarded list.`;
      break;
    case "extra_time_unavailable":
      message = `No Extra time available for ${error.domain}.`;
      break;
    case "invalid_duration":
      message = "Pass length must be between 1 and 240 minutes.";
      break;
    case "reason_too_long":
      message = `Keep your reason under ${String(error.maxLength)} characters.`;
      break;
  }
  return message;
}

/** Maps a background error value to the runtime-message failure reply. */
export function formatError(error: BackgroundError): ExtensionFailure {
  return { ok: false, errorType: error.type, message: describeError(error) };
}

/** The reply to an operation's result: `toReply` of its value, or its error formatted. */
export function replyWith<T, R>(
  result: Result<T, BackgroundError>,
  toReply: (value: T) => R,
): R | ExtensionFailure {
  return result.ok ? toReply(result.value) : formatError(result.error);
}
