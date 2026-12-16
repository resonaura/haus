/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { formatSyncCursor, SYNC_PROTOCOL_VERSION } from '@haus/core/sync';
import { HistoryJournal, selectHistoryStorageProvider } from '../../src/sync/history.js';

describe('HistoryJournal & distributed storage delegation (§16)', () => {
  it('deduplicates by origin event id, tracks eviction gaps, and enforces provider generation on ack', () => {
    const journal = new HistoryJournal('nano-1', 2, { maxEvents: 8 });
    const e1 = journal.append({ id: 'nano-1:2:1', kind: 'state_change', value: { on: true } });
    const dup = journal.append({ id: 'nano-1:2:1', kind: 'state_change', value: { on: true } });
    expect(dup.seq).toBe(e1.seq);

    for (let i = 2; i <= 12; i += 1) {
      journal.append({ kind: 'state_change', value: { step: i } });
    }
    expect(journal.head().head).toBe(12);
    expect(journal.head().floor).toBe(4);
    expect(journal.head().evictedUnacked).toBe(4);

    // Cursor from before floor gets an explicit SyncGap instead of silent loss!
    const oldCursor = formatSyncCursor({
      v: SYNC_PROTOCOL_VERSION,
      stream: 'history',
      nodeId: 'nano-1',
      epoch: 2,
      seq: 1,
    });
    const page = journal.changes({ stream: 'history', cursor: oldCursor, limit: 10 });
    expect(page.status).toBe('ok');
    if (page.status === 'ok') {
      expect(page.gap).toEqual({ fromSeq: 2, toSeq: 4 });
      expect(page.changes.length).toBe(8);
    }

    // Durable provider ack at generation 2 safely evicts acknowledged history.
    const ackCursor = formatSyncCursor({
      v: SYNC_PROTOCOL_VERSION,
      stream: 'history',
      nodeId: 'nano-1',
      epoch: 2,
      seq: 10,
    });
    const okAck = journal.ack({
      stream: 'history',
      cursor: ackCursor,
      providerId: 'air-1',
      generation: 2,
    });
    expect(okAck.accepted).toBe(true);
    expect(okAck.ackedSeq).toBe(10);
    expect(okAck.evictedCount).toBe(6);

    // Stale generation 1 provider CANNOT release journal space!
    const staleAck = journal.ack({
      stream: 'history',
      cursor: ackCursor,
      providerId: 'old-provider',
      generation: 1,
    });
    expect(staleAck.accepted).toBe(false);
    expect(staleAck.reason).toBe('stale_generation');
  });

  it('prevents ping-pong storage provider migration using cooldown and score-margin hysteresis', () => {
    const air = {
      nodeId: 'air-1',
      healthy: true,
      servesStorage: true,
      freeStorageMib: 32_768,
      reliabilityPct: 98,
      activeWorkloads: 2,
    };
    const diySmall = {
      nodeId: 'diy-1',
      healthy: true,
      servesStorage: true,
      freeStorageMib: 35_000,
      reliabilityPct: 98,
      activeWorkloads: 2,
    };
    const diyLarge = {
      nodeId: 'diy-2',
      healthy: true,
      servesStorage: true,
      freeStorageMib: 64_000,
      reliabilityPct: 99,
      activeWorkloads: 1,
    };

    const s1 = selectHistoryStorageProvider([air], undefined, 1000);
    expect(s1?.providerId).toBe('air-1');
    expect(s1?.generation).toBe(1);

    // Within cooldown: stays on healthy air-1 even with larger diy-2!
    const s2 = selectHistoryStorageProvider([air, diyLarge], s1, 10_000);
    expect(s2?.providerId).toBe('air-1');
    expect(s2?.migrated).toBe(false);

    // After cooldown but marginal (<20%) advantage: stays on air-1!
    const s3 = selectHistoryStorageProvider([air, diySmall], s1, 400_000);
    expect(s3?.providerId).toBe('air-1');
    expect(s3?.migrated).toBe(false);

    // After cooldown AND >20% stronger score: migrates cleanly with bumped generation!
    const s4 = selectHistoryStorageProvider([air, diyLarge], s1, 400_000);
    expect(s4?.providerId).toBe('diy-2');
    expect(s4?.generation).toBe(2);
    expect(s4?.migrated).toBe(true);
  });
});
