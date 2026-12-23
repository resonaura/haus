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

## Mobile

`apps/mobile/src/home/hub-feed.ts` keeps the Mobile home current. Against a Hub with
`/api/sync` it bootstraps from snapshots (`device`, `room`, `scene`, `state`), opens the live
socket in the foreground (`hub-live.ts`, React Native WebSocket with the bearer header) and pulls
deltas when `sync` or `devices` notices arrive. It polls (default 4 s) only while that socket is
down. Against an older Hub (`404`) it keeps the previous four-request REST refresh. The socket
closes when the app leaves the foreground.

## Desktop and Web

Desktop (`packages/host`) and Web (`apps/web`) share `fetchHubRefreshPayloads` and its follower
`packages/host/src/hub/management/hub-sync.ts`. Their 2 s tick reads `/api/sync/heads`; endpoint
states are pulled as deltas only when the `state` head moved, and a moved `config` head refreshes
devices, rooms, integrations and rules at once (the 30 s staleness timer stays as a backstop for
integration entries, which are not journaled). The device registry still comes from
`/api/devices`, whose view adds room-derived addresses the journal does not carry. Against a Hub
without `/api/sync` (`404`) both keep reading `/api/states`. The existing live socket still pushes
endpoint deltas between ticks.

## History on a client

A client does not pull the `history` stream. `HistoryShelf` in `packages/client/src/session/history.ts`
keeps what somebody opened: the last week of at most 32 entities, 4,000 points each and half a
megabyte in all. It asks the hub for the end only, with ten minutes that it knows already. If those
tell another story, the hub was set back, and everything is read again. While the hub is away the
page of a device shows what is there and says until when. A phone keeps it between starts, next to
the picture of the home, and forgets it on signing out.

## Not done yet

- `history` stream with gaps and storage-provider acknowledgements (`POST /api/sync/ack`, §53).
- Preferences, groups and schedules in the config stream.
- Desktop and Web still tick every 2 s (one heads read) and keep no replica across restarts;
  Mobile keeps replicas in memory only, its encrypted MMKV snapshot cache still covers cold start
  and offline display (§26.2). In the background a phone only looks at the home for its widgets and
  notifications ([surface.md](clients/surface.md)); it does not pull the journal (§26.3).
- Journaled device values are stored rows; clients that need Haus addresses read `/api/devices`.
