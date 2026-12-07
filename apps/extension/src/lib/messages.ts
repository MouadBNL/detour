import type { EndedAccessWindow } from "./access-windows.ts";
import { isFollowUp, type FollowUp } from "./follow-up.ts";
import { MAX_REASON_LENGTH } from "./form-schemas.ts";
import type { GuardState } from "./guard-view.ts";
import type { HistoryDay } from "./history.ts";

/** Longest Access window a Request may ask for. */
const MAX_GRANT_MINUTES = 240;

/** Whether the background could open its IndexedDB (not in Firefox permanent private browsing). */
export type DatabaseStatus = "available" | "unavailable";

export type ExpiredTabAction = "overlay" | "redirect";

export type HostAccessStatus = "granted" | "revoked";

export type GuardedSiteStatus = {
  readonly domain: string;
  readonly hostAccess: HostAccessStatus;
};

export type ExtensionStatus = {
  readonly database: DatabaseStatus;
  readonly state: GuardState;
  readonly sites: readonly GuardedSiteStatus[];
  readonly dynamicRuleCount: number;
  readonly sessionRuleCount: number;
  readonly nextAlarmAtMs: number | null;
};

/** A Request as the Gate makes it: the site, how many minutes and why. */
export type RequestInput = {
  readonly domain: string;
  readonly durationMinutes: number;
  readonly reason: string;
  /** The Gate hit the Request was made from, when the Gate recorded one. */
  readonly gateHitId?: string;
};

export type ExtensionMessage =
  | { readonly type: "get_status" }
  | { readonly type: "set_paused"; readonly paused: boolean }
  | { readonly type: "add_site"; readonly domain: string }
  | { readonly type: "remove_site"; readonly domain: string }
  | ({ readonly type: "grant_access" } & RequestInput)
  | { readonly type: "record_gate_hit"; readonly domain: string }
  | { readonly type: "reconcile_now"; readonly expiredAction?: ExpiredTabAction }
  | { readonly type: "get_expiry_context" }
  | { readonly type: "take_extra_time" }
  | { readonly type: "submit_follow_up"; readonly followUp: FollowUp }
  | { readonly type: "list_history" }
  | { readonly type: "clear_history" };

export type ExtensionResponse =
  | { readonly ok: true; readonly type: "status"; readonly status: ExtensionStatus }
  | {
      readonly ok: true;
      readonly type: "grant_installed";
      readonly domain: string;
      readonly expiresAtMs: number;
      readonly sessionRuleCount: number;
    }
  | {
      readonly ok: true;
      readonly type: "expiry_context";
      readonly context: EndedAccessWindow | null;
    }
  | {
      readonly ok: true;
      readonly type: "extra_time_added";
      readonly domain: string;
      readonly expiresAtMs: number;
    }
  | {
      readonly ok: true;
      readonly type: "follow_up_recorded";
      readonly domain: string;
      readonly followUp: FollowUp;
    }
  | { readonly ok: true; readonly type: "gate_hit_recorded"; readonly gateHitId: string }
  | { readonly ok: true; readonly type: "history"; readonly days: readonly HistoryDay[] }
  | { readonly ok: true; readonly type: "history_cleared" }
  | { readonly ok: false; readonly errorType: string; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Longest Gate hit ID accepted from a page; the background issues UUIDs. */
const MAX_GATE_HIT_ID_LENGTH = 64;

function isGateHitId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_GATE_HIT_ID_LENGTH;
}

/** True when `minutes` is a finite Request length between 1 and `MAX_GRANT_MINUTES`. */
export function isValidGrantDuration(minutes: number): boolean {
  return Number.isFinite(minutes) && minutes >= 1 && minutes <= MAX_GRANT_MINUTES;
}

/** Validates a `grant_access` payload: a Request's minutes, its reason and an optional Gate hit ID. */
function parseGrantAccess(raw: Record<string, unknown>): ExtensionMessage | null {
  const domain = raw["domain"];
  const durationMinutes = raw["durationMinutes"];
  const reason = raw["reason"];
  const gateHitId = raw["gateHitId"];
  if (
    typeof domain !== "string" ||
    typeof durationMinutes !== "number" ||
    typeof reason !== "string" ||
    !isValidGrantDuration(durationMinutes) ||
    reason.trim().length > MAX_REASON_LENGTH ||
    (gateHitId !== undefined && !isGateHitId(gateHitId))
  ) {
    return null;
  }
  return gateHitId === undefined
    ? { type: "grant_access", domain, durationMinutes, reason }
    : { type: "grant_access", domain, durationMinutes, reason, gateHitId };
}

/** Validates an untrusted runtime message payload into a typed `ExtensionMessage`. */
export function parseExtensionMessage(raw: unknown): ExtensionMessage | null {
  if (!isRecord(raw) || typeof raw["type"] !== "string") return null;
  switch (raw["type"]) {
    case "get_status":
      return { type: "get_status" };
    case "set_paused":
      return typeof raw["paused"] === "boolean"
        ? { type: "set_paused", paused: raw["paused"] }
        : null;
    case "add_site":
      return typeof raw["domain"] === "string" ? { type: "add_site", domain: raw["domain"] } : null;
    case "remove_site":
      return typeof raw["domain"] === "string"
        ? { type: "remove_site", domain: raw["domain"] }
        : null;
    case "grant_access":
      return parseGrantAccess(raw);
    case "record_gate_hit":
      return typeof raw["domain"] === "string"
        ? { type: "record_gate_hit", domain: raw["domain"] }
        : null;
    case "reconcile_now": {
      const action = raw["expiredAction"];
      return action === "overlay" || action === "redirect"
        ? { type: "reconcile_now", expiredAction: action }
        : { type: "reconcile_now" };
    }
    case "get_expiry_context":
      return { type: "get_expiry_context" };
    case "take_extra_time":
      return { type: "take_extra_time" };
    case "submit_follow_up": {
      const followUp = raw["followUp"];
      return isFollowUp(followUp) ? { type: "submit_follow_up", followUp } : null;
    }
    case "list_history":
      return { type: "list_history" };
    case "clear_history":
      return { type: "clear_history" };
    default:
      return null;
  }
}
