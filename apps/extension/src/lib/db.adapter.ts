import { err, ok, type Result } from "@detour/result";
import { wrap, type DBSchema, type IDBPDatabase } from "idb";
import type { z } from "zod";
import { detourEventSchema, type DetourEvent } from "./events.ts";
import {
  DEFAULT_SETTINGS,
  SETTING_KEYS,
  SETTING_SCHEMAS,
  type SettingKey,
  type Settings,
} from "./settings.ts";

export const DETOUR_DB_NAME = "detour";
const DETOUR_DB_VERSION = 1;

/**
 * The extension's only database (ADR 0005). Values are `unknown` on purpose: IndexedDB returns
 * whatever was stored, so every read goes through Zod.
 */
interface DetourDbSchema extends DBSchema {
  settings: { key: SettingKey; value: unknown };
  /** Created now so storing credentials later needs no upgrade; nothing writes it yet. */
  secrets: { key: string; value: unknown };
  events: {
    key: string;
    value: unknown;
    indexes: { "by-time": number; "by-site-time": [string, number]; "by-request": string };
  };
}

export type DetourDb = IDBPDatabase<DetourDbSchema>;

export type DbError =
  | { readonly type: "database_unavailable"; readonly cause: unknown }
  | { readonly type: "storage_failed"; readonly operation: string; readonly cause: unknown }
  | { readonly type: "invalid_row"; readonly store: "settings" | "events"; readonly key: string };

/** Everything guard state is derived from: the settings and the whole event log, oldest first. */
export type GuardRecords = {
  readonly settings: Settings;
  readonly events: readonly DetourEvent[];
};

/** Settings to overwrite and events to append, committed together or not at all. */
export type StoreChange = {
  readonly settings: Partial<Settings>;
  readonly events: readonly DetourEvent[];
};

/** `idb` types a database wrapped from a raw open request as schema-less; this one is ours. */
function isDetourDb(db: IDBPDatabase): db is IDBPDatabase & DetourDb {
  return db.name === DETOUR_DB_NAME;
}

function upgrade(db: IDBPDatabase, oldVersion: number): void {
  if (oldVersion < 1) {
    db.createObjectStore("settings");
    db.createObjectStore("secrets");
    const events = db.createObjectStore("events", { keyPath: "id" });
    events.createIndex("by-time", "atMs");
    events.createIndex("by-site-time", ["site", "atMs"]);
    events.createIndex("by-request", "requestId");
  }
}

async function openDetourDb(
  factory: IDBFactory,
  onClosed: () => void,
): Promise<Result<DetourDb, DbError>> {
  try {
    const request = factory.open(DETOUR_DB_NAME, DETOUR_DB_VERSION);
    request.addEventListener("upgradeneeded", (event) => {
      upgrade(wrap(request.result), event.oldVersion);
    });
    const db = await wrap(request);
    if (db === undefined || !isDetourDb(db)) {
      return err({ type: "database_unavailable", cause: "no database" });
    }
    // Never block a newer version of the extension from upgrading the schema.
    db.addEventListener("versionchange", () => {
      db.close();
      onClosed();
    });
    db.addEventListener("close", onClosed);
    return ok(db);
  } catch (cause) {
    // Firefox permanent private browsing throws `InvalidStateError` here (ADR 0002).
    return err({ type: "database_unavailable", cause });
  }
}

/**
 * Opens the database from `factory` on first use and reuses the connection until it closes. A
 * failed open is not cached, so the next operation tries again.
 */
export function createDatabaseConnection(factory: IDBFactory): {
  readonly open: () => Promise<Result<DetourDb, DbError>>;
} {
  let pending: Promise<Result<DetourDb, DbError>> | null = null;
  const forget = () => {
    pending = null;
  };
  return {
    open: async () => {
      pending ??= openDetourDb(factory, forget);
      const opened = await pending;
      if (!opened.ok) forget();
      return opened;
    },
  };
}

function parseSetting<T>(
  key: SettingKey,
  schema: z.ZodType<T>,
  raw: unknown,
  fallback: T,
): Result<T, DbError> {
  if (raw === undefined) return ok(fallback);
  const parsed = schema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : err({ type: "invalid_row", store: "settings", key });
}

function parseRecords(
  rawSettings: {
    readonly guardedSites: unknown;
    readonly paused: unknown;
    readonly pendingTabSweeps: unknown;
  },
  rawEvents: readonly unknown[],
): Result<GuardRecords, DbError> {
  const guardedSites = parseSetting(
    "guardedSites",
    SETTING_SCHEMAS.guardedSites,
    rawSettings.guardedSites,
    DEFAULT_SETTINGS.guardedSites,
  );
  if (!guardedSites.ok) return guardedSites;
  const paused = parseSetting(
    "paused",
    SETTING_SCHEMAS.paused,
    rawSettings.paused,
    DEFAULT_SETTINGS.paused,
  );
  if (!paused.ok) return paused;
  const pendingTabSweeps = parseSetting(
    "pendingTabSweeps",
    SETTING_SCHEMAS.pendingTabSweeps,
    rawSettings.pendingTabSweeps,
    DEFAULT_SETTINGS.pendingTabSweeps,
  );
  if (!pendingTabSweeps.ok) return pendingTabSweeps;

  const events: DetourEvent[] = [];
  for (const raw of rawEvents) {
    const parsed = detourEventSchema.safeParse(raw);
    if (!parsed.success) return err({ type: "invalid_row", store: "events", key: rowKey(raw) });
    events.push(parsed.data);
  }
  return ok({
    settings: {
      guardedSites: guardedSites.value,
      paused: paused.value,
      pendingTabSweeps: pendingTabSweeps.value,
    },
    events,
  });
}

function rowKey(raw: unknown): string {
  if (typeof raw === "object" && raw !== null && "id" in raw && typeof raw.id === "string") {
    return raw.id;
  }
  return "unknown";
}

/** Reads every setting and the whole event log (oldest first) in one read-only transaction. */
export async function readGuardRecords(db: DetourDb): Promise<Result<GuardRecords, DbError>> {
  try {
    const tx = db.transaction(["settings", "events"], "readonly");
    const settings = tx.objectStore("settings");
    const [guardedSites, paused, pendingTabSweeps, events] = await Promise.all([
      settings.get("guardedSites"),
      settings.get("paused"),
      settings.get("pendingTabSweeps"),
      tx.objectStore("events").index("by-time").getAll(),
      tx.done,
    ]);
    return parseRecords({ guardedSites, paused, pendingTabSweeps }, events);
  } catch (cause) {
    return err({ type: "storage_failed", operation: "read", cause });
  }
}

/**
 * Overwrites the given settings and appends the events in one read-write transaction, so a state
 * change and its events are committed together or not at all.
 */
export async function commitChange(
  db: DetourDb,
  change: StoreChange,
): Promise<Result<undefined, DbError>> {
  try {
    const tx = db.transaction(["settings", "events"], "readwrite");
    const settings = tx.objectStore("settings");
    const events = tx.objectStore("events");
    const writes: Promise<unknown>[] = [];
    for (const key of SETTING_KEYS) {
      const value = change.settings[key];
      if (value !== undefined) writes.push(settings.put(value, key));
    }
    for (const event of change.events) writes.push(events.add(event));
    await Promise.all([...writes, tx.done]);
    return ok(undefined);
  } catch (cause) {
    return err({ type: "storage_failed", operation: "commit", cause });
  }
}

/** Deletes the events with the given ids in one read-write transaction. */
export async function deleteEvents(
  db: DetourDb,
  ids: readonly string[],
): Promise<Result<undefined, DbError>> {
  try {
    const tx = db.transaction("events", "readwrite");
    const events = tx.objectStore("events");
    await Promise.all([...ids.map((id) => events.delete(id)), tx.done]);
    return ok(undefined);
  } catch (cause) {
    return err({ type: "storage_failed", operation: "delete", cause });
  }
}
