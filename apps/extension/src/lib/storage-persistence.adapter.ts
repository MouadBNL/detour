/**
 * Asks the browser not to evict the extension's IndexedDB. Best effort only: Chrome answers
 * `false` and keeps the data anyway (ADR 0002), so nothing depends on the answer.
 */
export async function requestPersistentStorage(): Promise<void> {
  try {
    await navigator.storage.persist();
  } catch {
    // Unsupported or refused; the data is kept regardless.
  }
}
