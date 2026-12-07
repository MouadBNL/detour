import { z } from "zod";
import type { Clock } from "./clock.ts";
import { FOLLOW_UPS } from "./follow-up.ts";
import { MAX_REASON_LENGTH } from "./form-schemas.ts";

/** Bumped when an event's stored shape changes; readers reject versions they don't know. */
const EVENT_SCHEMA_VERSION = 1;

const eventBase = {
  id: z.string().min(1),
  v: z.literal(EVENT_SCHEMA_VERSION),
  /** UTC time the event was written. */
  atMs: z.number(),
  /** IANA time zone in force when the event was written. */
  timeZone: z.string().min(1),
};

/** Fields shared by every event about one Request and the Access window it opened. */
const requestScoped = {
  ...eventBase,
  site: z.string().min(1),
  requestId: z.string().min(1),
};

/** A user's visit to a guarded site that landed on the Gate; its `id` is the Gate hit ID. */
const gateHitEvent = z.object({
  ...eventBase,
  type: z.literal("gate_hit"),
  site: z.string().min(1),
});

const requestEvent = z.object({
  ...requestScoped,
  type: z.literal("request"),
  minutes: z.number(),
  reason: z.string().max(MAX_REASON_LENGTH),
  decision: z.literal("grant"),
  /** The Gate hit this Request was made from, or null when none was recorded. */
  gateHitId: z.string().nullable(),
});

const accessWindowOpenedEvent = z.object({
  ...requestScoped,
  type: z.literal("access_window_opened"),
  startMs: z.number(),
  endMs: z.number(),
});

const extraTimeEvent = z.object({
  ...requestScoped,
  type: z.literal("extra_time"),
  minutes: z.number(),
  endMs: z.number(),
});

/**
 * Why an Access window ended: at its scheduled end (with any Extra time), early because its site
 * was removed, or early because a new Request on its site replaced it.
 */
const WINDOW_END_CAUSES = ["scheduled", "site_removed", "replaced"] as const;

export type WindowEndCause = (typeof WINDOW_END_CAUSES)[number];

const accessWindowEndedEvent = z.object({
  ...requestScoped,
  type: z.literal("access_window_ended"),
  endedAtMs: z.number(),
  cause: z.enum(WINDOW_END_CAUSES),
});

/** How the end-of-window sweep stopped the user: the dialog, or a redirect to the Gate. */
const EXIT_HIT_VIAS = ["dialog", "redirect"] as const;

export type ExitHitVia = (typeof EXIT_HIT_VIAS)[number];

const exitHitEvent = z.object({
  ...requestScoped,
  type: z.literal("exit_hit"),
  via: z.enum(EXIT_HIT_VIAS),
});

const followUpEvent = z.object({
  ...requestScoped,
  type: z.literal("follow_up"),
  followUp: z.enum(FOLLOW_UPS),
});

const settingChangedEvent = z.object({
  ...eventBase,
  type: z.literal("setting_changed"),
  change: z.enum(["site_added", "site_removed", "paused", "resumed"]),
  site: z.string().min(1).optional(),
});

/** Validates one row of the `events` store. */
export const detourEventSchema = z.discriminatedUnion("type", [
  gateHitEvent,
  requestEvent,
  accessWindowOpenedEvent,
  extraTimeEvent,
  accessWindowEndedEvent,
  exitHitEvent,
  followUpEvent,
  settingChangedEvent,
]);

/** One append-only fact in the event log (ADR 0005). */
export type DetourEvent = z.infer<typeof detourEventSchema>;

/** What a caller supplies for an event; the id, version, time and time zone are filled in. */
type EventPayload = DetourEvent extends infer E
  ? E extends DetourEvent
    ? Omit<E, "id" | "v" | "atMs" | "timeZone">
    : never
  : never;

/** Builds an event stamped with a fresh id, `clock`'s time and its time zone. */
export function newEvent(clock: Clock, payload: EventPayload): DetourEvent {
  return {
    ...payload,
    id: crypto.randomUUID(),
    v: EVENT_SCHEMA_VERSION,
    atMs: clock.nowMs,
    timeZone: clock.timeZone,
  };
}
