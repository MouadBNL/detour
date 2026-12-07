# ADR 0005: Extension data is settings, secrets and an append-only event log

- **Status:** Accepted
- **Date:** 2026-12-07
- **Context:** Refines ADR 0002 item 3 (all extension data in extension-origin IndexedDB) now that
  Detour starts recording history.

The extension's IndexedDB holds exactly three stores. `settings` is a key–value store of the
user's configuration (guarded sites, pause) with one Zod schema per key, plus internal bookkeeping
keys that the JSON export skips. `secrets` holds credentials (the `dtr_...` token, the BYOK key)
and is never exported or sent in a message reply. `events` is an append-only log of facts: **Gate
hit**, **Request** with its **Decision**, **Access window** opened and ended, **Extra time**, **Exit
hit**, **Follow-up**, and setting changes. Anything about **Requests**, including which **Access
windows** are open now, is queried from the log and never stored a second time. Each event stores
its UTC time and the IANA time zone it happened in.

## Considered Options

- **One stored snapshot, as the spike did.** Open windows and recent expiries would duplicate the
  log and could drift from it.
- **Everything derived from events (full event sourcing).** Clearing history would unguard every
  site, importing a backup or syncing a device would silently change what is guarded, and a bug
  reading an old event could fail open. Settings therefore stay a stored record; changing one also
  appends an event so history can show it.
- **UTC time only.** Cheapest, but travelling re-sorts past events into other days and hours
  (around the 4:00 AM day boundary), and the zone can never be recovered for events already written.

## Consequences

- Clearing or importing history never changes which sites are guarded. v1 offers only "clear all
  history"; deleting single **Requests** waits for sync, which must propagate deletions.
- Export dumps `settings` (minus internal keys) and `events`; credentials cannot leak into it by
  construction.
- The decision engine (ADR 0004) and the dashboard read the same log, so it needs indexes for
  "this site, today" and "most recent first".
- The one adapter owning the database (`idb` today) validates every row it reads with Zod, because
  IndexedDB types are trusted, not checked.
