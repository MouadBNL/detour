import {
  IDBCursor,
  IDBCursorWithValue,
  IDBDatabase,
  IDBFactory,
  IDBIndex,
  IDBKeyRange,
  IDBObjectStore,
  IDBOpenDBRequest,
  IDBRequest,
  IDBTransaction,
} from "fake-indexeddb";
import { onTestFinished, vi } from "vite-plus/test";
import type { DetourEvent } from "../lib/events.ts";

/**
 * `idb` checks values with `instanceof IDBRequest`, `IDBDatabase`… against globals, which Node
 * lacks. Installs fake-indexeddb's classes for those checks only; no global `indexedDB` factory is
 * installed, so every test passes its own factory explicitly.
 */
function installIdbClassGlobals(): void {
  Object.assign(globalThis, {
    IDBCursor,
    IDBCursorWithValue,
    IDBDatabase,
    IDBIndex,
    IDBKeyRange,
    IDBObjectStore,
    IDBOpenDBRequest,
    IDBRequest,
    IDBTransaction,
  });
}

/** A fresh, empty in-memory IndexedDB, isolated from every other test. */
export function freshIdbFactory(): IDBFactory {
  installIdbClassGlobals();
  return new IDBFactory();
}

/**
 * A factory whose database Detour cannot open: it already exists at a newer version, so the open
 * request fails (as Firefox permanent private browsing fails with `InvalidStateError`).
 */
export async function idbFactoryThatFailsToOpen(databaseName: string): Promise<IDBFactory> {
  const factory = freshIdbFactory();
  await new Promise<void>((resolve) => {
    const request = factory.open(databaseName, Number.MAX_SAFE_INTEGER);
    request.addEventListener("success", () => {
      request.result.close();
      resolve();
    });
  });
  return factory;
}

/**
 * Writes `row` straight into the `events` store of `databaseName`, skipping every check the
 * extension makes, as a row left by a corrupt or foreign write would be.
 */
export function putRawEvent(
  factory: IDBFactory,
  databaseName: string,
  row: Record<string, unknown>,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const request = factory.open(databaseName);
    request.addEventListener("success", () => {
      const db = request.result;
      const tx = db.transaction("events", "readwrite");
      tx.objectStore("events").put(row);
      tx.addEventListener("complete", () => {
        db.close();
        resolve();
      });
    });
  });
}

/** Abort the next matching transaction so the database adapter receives a real AbortError. */
export function abortEventWrite(type: DetourEvent["type"]): void {
  const spy = vi.spyOn(IDBObjectStore.prototype, "add");
  onTestFinished(() => {
    spy.mockRestore();
  });
  spy.mockImplementationOnce(function write(
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    // The one-shot mock is consumed. Run the real add and rearm only for an unrelated event.
    const request = this.add(value, key);
    if (
      this.name === "events" &&
      typeof value === "object" &&
      value !== null &&
      "type" in value &&
      value.type === type
    ) {
      request.addEventListener("success", () => this.transaction.abort());
    } else {
      spy.mockImplementationOnce(write);
    }
    return request;
  });
}
