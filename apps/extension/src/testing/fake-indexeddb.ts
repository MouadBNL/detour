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
