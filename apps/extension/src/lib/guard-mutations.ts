import { err, ok, type Result } from "@detour/result";
import {
  canTakeExtraTime,
  collectAccessWindows,
  isOpen,
  latestWindowFor,
  type AccessWindow,
} from "./access-windows.ts";
import type { Clock } from "./clock.ts";
import { newEvent, type DetourEvent, type WindowEndCause } from "./events.ts";
import { MAX_REASON_LENGTH } from "./form-schemas.ts";
import type {
  ExtraTimeUnavailableError,
  InvalidDurationError,
  ReasonTooLongError,
  SiteNotGuardedError,
} from "./background-errors.ts";
import {
  findMatchingGuardedSite,
  hostnameMatchesDomain,
  normalizeDomain,
  type DomainError,
} from "./guard-state.ts";
import { isValidGrantDuration, type RequestInput } from "./messages.ts";
import { removeDomainPermission } from "./permissions.adapter.ts";
import {
  commitGuardStep,
  NO_CHANGE,
  type ReconcileError,
  type ReconcileResult,
  type StepContext,
} from "./reconcile.ts";

/** The one-time Extra time ("wrap-up" in the UI). */
const EXTRA_TIME_MINUTES = 2;

/** Why a Request opened no Access window. */
type RequestError =
  | ReconcileError
  | DomainError
  | SiteNotGuardedError
  | InvalidDurationError
  | ReasonTooLongError;

type AccessResult = ReconcileResult & {
  readonly extra: { readonly domain: string; readonly expiresAtMs: number };
};

/** Ends every open window on `domain` before its scheduled end, for `cause`. */
function endOpenWindowsEarly(
  windows: readonly AccessWindow[],
  domain: string,
  clock: Clock,
  cause: Exclude<WindowEndCause, "scheduled">,
): readonly DetourEvent[] {
  return windows
    .filter((window) => window.domain === domain && isOpen(window, clock.nowMs))
    .map((window) =>
      newEvent(clock, {
        type: "access_window_ended",
        site: domain,
        requestId: window.requestId,
        endedAtMs: clock.nowMs,
        cause,
      }),
    );
}

/** Pauses or resumes guarding, recording the change when it is one. */
export function setPausedState(
  ctx: StepContext,
  paused: boolean,
): Promise<Result<ReconcileResult, ReconcileError>> {
  return commitGuardStep(ctx, (records) => {
    if (records.settings.paused === paused) return ok({ change: NO_CHANGE, extra: null });
    const change = paused ? "paused" : "resumed";
    return ok({
      change: {
        settings: { paused },
        events: [newEvent(ctx.clock, { type: "setting_changed", change })],
      },
      extra: null,
    });
  });
}

/** Adds a normalized domain to the guarded sites, recording the change when it is one. */
export async function addGuardedSite(
  ctx: StepContext,
  rawDomain: string,
): Promise<Result<ReconcileResult, ReconcileError | DomainError>> {
  const normalized = normalizeDomain(rawDomain);
  if (!normalized.ok) return normalized;
  const domain = normalized.value;
  return commitGuardStep(ctx, (records) => {
    const sites = records.settings.guardedSites;
    if (sites.some((site) => site.domain === domain)) return ok({ change: NO_CHANGE, extra: null });
    return ok({
      change: {
        settings: { guardedSites: [...sites, { domain }] },
        events: [
          newEvent(ctx.clock, { type: "setting_changed", change: "site_added", site: domain }),
        ],
      },
      extra: null,
    });
  });
}

/**
 * Removes a domain from the guarded sites, ending its open Access window early, then releases its
 * host permission unless another guarded site still relies on overlapping patterns.
 */
export async function removeGuardedSite(
  ctx: StepContext,
  rawDomain: string,
): Promise<Result<ReconcileResult, ReconcileError | DomainError>> {
  const normalized = normalizeDomain(rawDomain);
  if (!normalized.ok) return normalized;
  const domain = normalized.value;
  const committed = await commitGuardStep(ctx, (records) => {
    const sites = records.settings.guardedSites;
    if (!sites.some((site) => site.domain === domain)) {
      return ok({ change: NO_CHANGE, extra: null });
    }
    const removed = newEvent(ctx.clock, {
      type: "setting_changed",
      change: "site_removed",
      site: domain,
    });
    const endings = endOpenWindowsEarly(
      collectAccessWindows(records.events),
      domain,
      ctx.clock,
      "site_removed",
    );
    return ok({
      change: {
        settings: { guardedSites: sites.filter((site) => site.domain !== domain) },
        events: [removed, ...endings],
      },
      extra: null,
    });
  });
  if (!committed.ok) return committed;
  const overlapping = committed.value.status.state.sites.some(
    (site) =>
      hostnameMatchesDomain(site.domain, domain) || hostnameMatchesDomain(domain, site.domain),
  );
  // Best effort: the permission may already be absent; site removal has succeeded either way.
  if (!overlapping) await removeDomainPermission(domain);
  return committed;
}

/**
 * Makes a Request for the guarded site covering `input.domain` (`old.reddit.com` → `reddit.com`):
 * records it with its Decision (a Grant) and opens its Access window, replacing any window still
 * open on that site. Resolves once the DNR allow rule is in place, so the Gate can navigate back.
 */
export async function grantDomainAccess(
  ctx: StepContext,
  input: RequestInput,
): Promise<Result<AccessResult, RequestError>> {
  const host = normalizeDomain(input.domain);
  if (!host.ok) return host;
  if (!isValidGrantDuration(input.durationMinutes)) {
    return err({ type: "invalid_duration", durationMinutes: input.durationMinutes });
  }
  const reason = input.reason.trim();
  if (reason.length > MAX_REASON_LENGTH) {
    return err({ type: "reason_too_long", maxLength: MAX_REASON_LENGTH });
  }
  const { clock } = ctx;
  const expiresAtMs = clock.nowMs + Math.round(input.durationMinutes * 60_000);

  return commitGuardStep(ctx, (records) => {
    const site = findMatchingGuardedSite(host.value, records.settings.guardedSites);
    if (!site) return err({ type: "site_not_guarded", domain: host.value });
    const requestId = crypto.randomUUID();
    const scoped = { site: site.domain, requestId };
    const events = [
      ...endOpenWindowsEarly(collectAccessWindows(records.events), site.domain, clock, "replaced"),
      newEvent(clock, {
        ...scoped,
        type: "request",
        minutes: input.durationMinutes,
        reason,
        decision: "grant",
        ...(input.gateHitId === undefined ? {} : { gateHitId: input.gateHitId }),
      }),
      newEvent(clock, {
        ...scoped,
        type: "access_window_opened",
        startMs: clock.nowMs,
        endMs: expiresAtMs,
      }),
    ];
    return ok({ change: { settings: {}, events }, extra: { domain: site.domain, expiresAtMs } });
  });
}

/**
 * Adds the one-time Extra time to the latest Access window on the guarded site covering
 * `senderHost`. Requires that window to have ended on time and not to have had Extra time yet.
 */
export async function takeExtraTime(
  ctx: StepContext,
  senderHost: string,
): Promise<Result<AccessResult, ReconcileError | ExtraTimeUnavailableError>> {
  const { clock } = ctx;
  const expiresAtMs = clock.nowMs + EXTRA_TIME_MINUTES * 60_000;
  return commitGuardStep(ctx, (records) => {
    const site = findMatchingGuardedSite(senderHost, records.settings.guardedSites);
    const window = site ? latestWindowFor(collectAccessWindows(records.events), site.domain) : null;
    if (!site || !window || !canTakeExtraTime(window, clock.nowMs)) {
      return err({ type: "extra_time_unavailable", domain: senderHost });
    }
    const extraTime = newEvent(clock, {
      type: "extra_time",
      site: site.domain,
      requestId: window.requestId,
      minutes: EXTRA_TIME_MINUTES,
      endMs: expiresAtMs,
    });
    return ok({
      change: { settings: {}, events: [extraTime] },
      extra: { domain: site.domain, expiresAtMs },
    });
  });
}
