# Haus Sync Protocol on the Hub

Phase 78 §25. Wire contract: `packages/core/src/sync` (`@haus/core/sync`). Hub origin:
`apps/hub/src/sync`; schema: `apps/hub/src/storage/sync`.

## Streams

| Stream    | Records                                                           | Journal                      | Epoch                        |
| --------- | ----------------------------------------------------------------- | ---------------------------- | ---------------------------- |
| `config`  | `room`, `device`, `device_alias`, `scene`, `script`, `automation` | durable, database triggers   | random; replaced on rollback |
| `state`   | `endpoint` (full state plus availability)                         | in memory, state-cache order | random per boot              |
| `history` | not served yet (`404 sync_stream_unavailable`)                    | —                            | —                            |

Cluster coordination (leases, fencing, membership) never rides on these streams.

Record ids are `kind:entryId` for config and the endpoint id for state. An upsert carries the full
current value; a delete is a marker. Values are the same objects the REST API returns
(`/api/rooms`, `/api/devices`, `/api/scenes`, ...): credentials, pairings, integration entries and
Kitsune secrets are not journaled kinds.

## Config journal

`SyncJournal1797100000000` creates `sync_state` (`stream`, `epoch`, `head`, `floor`) and a
compacted `sync_journal` (one row per record at the sequence of its latest change), seeds it from
existing rows, and installs triggers on `standalone_home_entries` (SQLite triggers, PostgreSQL
PL/pgSQL). Every write path is journaled in the writing transaction, including cluster merge,
transfer and import code that bypasses the home service. A save that leaves the value unchanged
does not advance the head.

Reads take the head first and bound rows by it, so a page never claims a position it did not
scan, also under PostgreSQL READ COMMITTED. `next` may move past records that were compacted to a
later sequence or filtered out by `kinds`; it is never below the last change in the page.

Delete markers older than 30 days are pruned. The highest pruned sequence becomes `floor`, and a
cursor below it gets `resync_required` / `cursor_too_old`. A client that was away longer than the
retention therefore rebuilds from a snapshot instead of keeping records deleted meanwhile.

## Epochs and rollback

The Hub keeps the highest config sequence it ever served in `<data>/sync-origin.json`, beside the
catalog. At start it keeps the catalog's epoch only when that mark has the same epoch and does not
exceed the catalog head. A restored backup, a copied catalog, a switch between SQLite and
PostgreSQL, or a missing mark starts a new epoch, and clients get `epoch_changed`. The mark is
written durably before a page or snapshot is returned.

Backup export (`VACUUM INTO`, PostgreSQL-to-SQLite copy) keeps the exact journal and epoch.
`haus migrate-pg` does not copy the sync tables: the target's triggers journal the copied rows
under the target's own epoch.

## Endpoints

All behind `AuthGuard` and `ServesCapability('hub.storage', 'hub.live')`:

- `GET /api/sync/changes?stream=&cursor=&limit=&kinds=` returns a `SyncChangesPage` or
  `resync_required` with `cursor_missing`, `cursor_invalid`, `node_changed`, `epoch_changed`,
  `cursor_ahead` or `cursor_too_old`.
- `GET /api/sync/snapshot?stream=&after=&limit=&kinds=` returns current records paged by id. Its
  `cursor` is the head read before the first record, so changes made while paging are replayed.
- `GET /api/sync/heads` returns the current heads.

Committed transactions (`Transactions.onCommit`) trigger a debounced `sync` live notice with the
heads, so clients fetch changes on demand. Writes outside `Transactions.run` are still journaled;
they are only announced with the next notice.

Clients use `SyncEngine` from `@haus/core/sync`: snapshot bootstrap, incremental pages, resync on
any refusal or non-contiguous page, coalesced pulls, an optional replica store saved after every
page.

Tests: `apps/hub/test/sync/journal.test.ts` (SQLite, and PostgreSQL with
`HAUS_TEST_PG_CATALOG_URL`), `apps/hub/test/sync/http.test.ts`,
`packages/core/test/sync/{serve,engine}.test.ts`.

## Not done yet

- `history` stream with gaps and storage-provider acknowledgements (`POST /api/sync/ack`, §53).
- Preferences, groups and schedules in the config stream.
- Mobile, Desktop and Web clients still poll; moving them onto these endpoints and the `sync`
  live notice is §26–§27.
