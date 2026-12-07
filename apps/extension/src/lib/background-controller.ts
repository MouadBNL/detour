import type { Result } from "@detour/result";
import type { Browser } from "wxt/browser";
import { collectAccessWindows, endedWindowContext } from "./access-windows.ts";
import { formatError } from "./background-errors.ts";
import { enqueueBackground } from "./background-queue.ts";
import type { Clock } from "./clock.ts";
import { createDatabaseConnection, readGuardRecords, type DetourDb } from "./db.adapter.ts";
import { buildBlockedRedirectUrl } from "./dnr-projection.ts";
import { getBlockedPageUrl } from "./dnr.adapter.ts";
import { recordGateHit } from "./gate-hits.ts";
import {
  addGuardedSite,
  grantDomainAccess,
  removeGuardedSite,
  setPausedState,
  takeExtraTime,
} from "./guard-mutations.ts";
import { extractWebHostname } from "./guard-state.ts";
import { clearHistory } from "./clear-history.ts";
import type { FollowUp } from "./follow-up.ts";
import { readExtensionStatus } from "./extension-status.ts";
import { buildHistory } from "./history.ts";
import {
  parseExtensionMessage,
  type ExtensionMessage,
  type ExtensionResponse,
} from "./messages.ts";
import {
  reconcile,
  releaseGuarding,
  type ReconcileError,
  type ReconcileOptions,
  type ReconcileResult,
  type StepContext,
} from "./reconcile.ts";
import { dropLegacyStorage, type LegacyStorageError } from "./legacy-storage.adapter.ts";
import { getExtensionId, getExtensionOriginPrefix } from "./runtime.adapter.ts";
import { redirectTab } from "./tabs-scripting.adapter.ts";
import { recordFollowUp } from "./window-end.ts";

type Sender = Browser.runtime.MessageSender;

const UNAUTHORIZED: ExtensionResponse = {
  ok: false,
  errorType: "unauthorized_sender",
  message: "Untrusted message sender.",
};

function isOwnExtension(sender: Sender): boolean {
  return !sender.id || sender.id === getExtensionId();
}

/** True for this extension's own pages (popup, blocked page), never for content scripts. */
function isTrustedExtensionSender(sender: Sender): boolean {
  return (
    isOwnExtension(sender) &&
    typeof sender.url === "string" &&
    sender.url.startsWith(getExtensionOriginPrefix())
  );
}

/** True for trusted extension pages or for content scripts running in a web tab. */
function isTrustedOrTabSender(sender: Sender): boolean {
  if (isTrustedExtensionSender(sender)) return true;
  return isOwnExtension(sender) && extractWebHostname(sender.tab?.url) !== null;
}

function statusReply(result: Result<ReconcileResult, ReconcileError>): ExtensionResponse {
  return result.ok
    ? { ok: true, type: "status", status: result.value.status }
    : formatError(result.error);
}

type PrivilegedMessage = Exclude<
  ExtensionMessage,
  {
    readonly type:
      | "get_status"
      | "reconcile_now"
      | "get_expiry_context"
      | "take_extra_time"
      | "submit_follow_up"
      | "list_history"
      | "clear_history"
      | "record_gate_hit";
  }
>;

async function dispatchMutation(
  ctx: StepContext,
  message: PrivilegedMessage,
): Promise<ExtensionResponse> {
  let reply: ExtensionResponse;
  switch (message.type) {
    case "set_paused":
      reply = statusReply(await setPausedState(ctx, message.paused));
      break;
    case "add_site":
      reply = statusReply(await addGuardedSite(ctx, message.domain));
      break;
    case "remove_site":
      reply = statusReply(await removeGuardedSite(ctx, message.domain));
      break;
    case "grant_access": {
      const result = await grantDomainAccess(ctx, message);
      reply = result.ok
        ? {
            ok: true,
            type: "grant_installed",
            domain: result.value.extra.domain,
            expiresAtMs: result.value.extra.expiresAtMs,
            sessionRuleCount: result.value.status.sessionRuleCount,
          }
        : formatError(result.error);
      break;
    }
  }
  return reply;
}

async function resolveExpiryContext(
  db: DetourDb,
  sender: Sender,
  clock: Clock,
): Promise<ExtensionResponse> {
  const records = await readGuardRecords(db);
  if (!records.ok) return formatError(records.error);
  const windows = collectAccessWindows(records.value.events);
  const context = endedWindowContext(windows, extractWebHostname(sender.tab?.url), clock.nowMs);
  return { ok: true, type: "expiry_context", context };
}

const MISSING_TAB: ExtensionResponse = {
  ok: false,
  errorType: "invalid_sender",
  message: "Missing tab URL for the end-of-window dialog.",
};

/** Adds the one-time Extra time to the window that ended on the sender tab's site. */
async function addExtraTime(ctx: StepContext, sender: Sender): Promise<ExtensionResponse> {
  const senderHost = extractWebHostname(sender.tab?.url);
  if (senderHost === null) return MISSING_TAB;
  const result = await takeExtraTime(ctx, senderHost);
  return result.ok
    ? {
        ok: true,
        type: "extra_time_added",
        domain: result.value.extra.domain,
        expiresAtMs: result.value.extra.expiresAtMs,
      }
    : formatError(result.error);
}

/** Records the Follow-up on the window that ended on the sender tab's site, then gates the tab. */
async function submitFollowUp(
  ctx: StepContext,
  followUp: FollowUp,
  sender: Sender,
): Promise<ExtensionResponse> {
  const senderHost = extractWebHostname(sender.tab?.url);
  if (senderHost === null || typeof sender.tab?.id !== "number" || !sender.tab.url) {
    return MISSING_TAB;
  }
  const recorded = await recordFollowUp(ctx, senderHost, followUp);
  if (!recorded.ok) return formatError(recorded.error);
  const redirected = await redirectTab(
    sender.tab.id,
    buildBlockedRedirectUrl(getBlockedPageUrl(), sender.tab.url),
  );
  if (!redirected.ok) return formatError(redirected.error);
  return { ok: true, type: "follow_up_recorded", domain: recorded.value ?? senderHost, followUp };
}

/** The whole history at `clock`'s time, built from the event log, newest first. */
async function listHistory(db: DetourDb, clock: Clock): Promise<ExtensionResponse> {
  const records = await readGuardRecords(db);
  if (!records.ok) return formatError(records.error);
  return { ok: true, type: "history", days: buildHistory(records.value.events, clock.nowMs) };
}

async function gateHitReply(ctx: StepContext, domain: string): Promise<ExtensionResponse> {
  const result = await recordGateHit(ctx, domain);
  return result.ok
    ? { ok: true, type: "gate_hit_recorded", gateHitId: result.value }
    : formatError(result.error);
}

/** Handles a message whose sender is authorized, once the database is open. */
function dispatchWithDatabase(
  db: DetourDb,
  message: Exclude<ExtensionMessage, { readonly type: "get_status" | "reconcile_now" }>,
  sender: Sender,
  clock: Clock,
): Promise<ExtensionResponse> {
  const ctx: StepContext = { db, clock };
  if (message.type === "get_expiry_context") return resolveExpiryContext(db, sender, clock);
  if (message.type === "take_extra_time") return addExtraTime(ctx, sender);
  if (message.type === "submit_follow_up") return submitFollowUp(ctx, message.followUp, sender);
  if (message.type === "list_history") return listHistory(db, clock);
  if (message.type === "clear_history") return clearHistory(ctx);
  if (message.type === "record_gate_hit") return gateHitReply(ctx, message.domain);
  return dispatchMutation(ctx, message);
}

function isAuthorized(message: ExtensionMessage, sender: Sender): boolean {
  return message.type === "get_expiry_context" ||
    message.type === "take_extra_time" ||
    message.type === "submit_follow_up"
    ? isTrustedOrTabSender(sender)
    : isTrustedExtensionSender(sender);
}

export type BackgroundController = {
  /** Handles one typed runtime message arriving at the MV3 background. */
  readonly handleMessage: (
    rawMessage: unknown,
    sender: Sender,
    clock: Clock,
  ) => Promise<ExtensionResponse>;
  /** Rebuilds DNR rules, sweeps and the alarm from committed state; a no-op without a database. */
  readonly reconcile: (
    clock: Clock,
    options?: ReconcileOptions,
  ) => Promise<Result<ReconcileResult, ReconcileError>>;
  /** On install or update: drops old `storage.local` data, then reconciles. */
  readonly install: (
    clock: Clock,
  ) => Promise<Result<ReconcileResult, ReconcileError | LegacyStorageError>>;
};

/**
 * The background's message handler and reconcile over the database `idbFactory` opens. Every
 * operation runs serialized, one after the other, and takes the clock it runs at.
 */
export function createBackgroundController(idbFactory: IDBFactory): BackgroundController {
  const connection = createDatabaseConnection(idbFactory);

  const reconcileAt = (clock: Clock, options: ReconcileOptions = {}) =>
    enqueueBackground(async (): Promise<Result<ReconcileResult, ReconcileError>> => {
      const db = await connection.open();
      // No database (Firefox permanent private browsing): nothing is guarded.
      return db.ok ? reconcile({ db: db.value, clock, options }) : releaseGuarding(clock);
    });

  const handleMessage = async (
    rawMessage: unknown,
    sender: Sender,
    clock: Clock,
  ): Promise<ExtensionResponse> => {
    const message = parseExtensionMessage(rawMessage);
    if (!message) {
      return { ok: false, errorType: "invalid_message", message: "Unsupported message payload." };
    }
    if (!isAuthorized(message, sender)) return UNAUTHORIZED;
    if (message.type === "reconcile_now") {
      return statusReply(await reconcileAt(clock, { expiredAction: message.expiredAction }));
    }
    return enqueueBackground(async () => {
      const db = await connection.open();
      if (message.type === "get_status") {
        const status = await readExtensionStatus(db.ok ? db.value : null, clock);
        return status.ok
          ? { ok: true, type: "status", status: status.value }
          : formatError(status.error);
      }
      if (!db.ok) return formatError(db.error);
      return dispatchWithDatabase(db.value, message, sender, clock);
    });
  };

  const install = async (clock: Clock) => {
    const dropped = await dropLegacyStorage();
    const reconciled = await reconcileAt(clock);
    return dropped.ok ? reconciled : dropped;
  };

  return { handleMessage, reconcile: reconcileAt, install };
}
