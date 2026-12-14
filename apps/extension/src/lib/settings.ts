import { z } from "zod";
import { normalizeDomain, type GuardedSite } from "./guard-state.ts";

/** A domain already in the normalized form `normalizeDomain` produces. */
const domainSchema = z.string().refine((value) => {
  const normalized = normalizeDomain(value);
  return normalized.ok && normalized.value === value;
});

/** One Zod schema per key of the `settings` store (ADR 0005). */
export const SETTING_SCHEMAS = {
  guardedSites: z.array(z.object({ domain: domainSchema })),
  paused: z.boolean(),
  /** Internal bookkeeping, skipped by export: guarded sites whose tabs still need gating. */
  pendingTabSweeps: z.array(domainSchema),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;

/** The whole `settings` store, with defaults for keys never written. */
export type Settings = {
  readonly guardedSites: readonly GuardedSite[];
  readonly paused: boolean;
  readonly pendingTabSweeps: readonly string[];
};

export const DEFAULT_SETTINGS: Settings = {
  guardedSites: [],
  paused: false,
  pendingTabSweeps: [],
};

export const SETTING_KEYS: readonly SettingKey[] = ["guardedSites", "paused", "pendingTabSweeps"];
