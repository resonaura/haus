/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  SYNC_PROTOCOL_VERSION,
  type SyncOrigin,
  type SyncResyncReason,
  type SyncResyncRequired,
  type SyncStream,
} from './contract.js';
import { formatSyncCursor, parseSyncCursor } from './cursor.js';

/**
 * Journal position as the origin sees it. `floor` is the highest sequence the journal can no
 * longer replay (pruned tombstones, evicted entries); a cursor below it may have missed a delete.
 */
export interface SyncJournalHead extends SyncOrigin {
  readonly stream: SyncStream;
  readonly head: number;
  readonly floor: number;
}

export type SyncCursorResolution =
  | { readonly ok: true; readonly seq: number }
  | { readonly ok: false; readonly response: SyncResyncRequired };

export function syncResync(journal: SyncJournalHead, reason: SyncResyncReason): SyncResyncRequired {
  return {
    status: 'resync_required',
    protocol: SYNC_PROTOCOL_VERSION,
    stream: journal.stream,
    nodeId: journal.nodeId,
    epoch: journal.epoch,
    reason,
    head: journal.head,
    cursor: formatSyncCursor({ ...journal, seq: journal.head }),
  };
}

/**
 * Origin-side cursor check shared by every Hub, the reference cloud service and tests. A cursor is
 * served incrementally only when it belongs to this stream, node and epoch and lies inside the
 * replayable window; anything else is an explicit resync, never a silently partial page.
 */
export function resolveSyncCursor(
  text: string | undefined,
  journal: SyncJournalHead,
): SyncCursorResolution {
  const refuse = (reason: SyncResyncReason): SyncCursorResolution => ({
    ok: false,
    response: syncResync(journal, reason),
  });
  if (text === undefined || text.length === 0) return refuse('cursor_missing');
  const cursor = parseSyncCursor(text);
  if (!cursor || cursor.stream !== journal.stream) return refuse('cursor_invalid');
  if (cursor.nodeId !== journal.nodeId) return refuse('node_changed');
  if (cursor.epoch !== journal.epoch) return refuse('epoch_changed');
  if (cursor.seq > journal.head) return refuse('cursor_ahead');
  if (cursor.seq < journal.floor) return refuse('cursor_too_old');
  return { ok: true, seq: cursor.seq };
}
