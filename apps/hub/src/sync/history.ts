/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  SYNC_PAGE_DEFAULT,
  SYNC_PAGE_MAX,
  SYNC_PROTOCOL_VERSION,
  formatSyncCursor,
  parseSyncCursor,
  type SyncAck,
  type SyncChange,
  type SyncChangesQuery,
  type SyncChangesResponse,
  type SyncGap,
  type SyncSnapshotPage,
} from '@haus/core/sync';

export interface HistoryEventInput {
  /** Origin-scoped stable event identity (`<originNodeId>:<epoch>:<seq>` or explicit id). */
  readonly id?: string;
  readonly kind: string;
  readonly at?: number;
  readonly value: unknown;
}

export interface HistoryStorageCandidate {
  readonly nodeId: string;
  readonly healthy: boolean;
  readonly servesStorage: boolean;
  readonly freeStorageMib: number;
  readonly reliabilityPct: number;
  readonly activeWorkloads: number;
}

export interface HistoryStorageSelection {
  readonly providerId: string;
  readonly generation: number;
  readonly selectedAtMs: number;
  readonly migrated: boolean;
}

export interface HistoryAckResult {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly ackedSeq: number;
  readonly providerId: string;
  readonly generation: number;
  readonly evictedCount: number;
}

const DEFAULT_MAX_EVENTS = 10_000;
const DEFAULT_COOLDOWN_MS = 300_000;
const HYSTERESIS_MARGIN_NUM = 120;
const HYSTERESIS_MARGIN_DEN = 100;

function scoreCandidate(c: HistoryStorageCandidate): number {
  if (!c.healthy || !c.servesStorage || c.freeStorageMib < 4) return 0;
  const cap = Math.min(c.freeStorageMib, 65_536);
  const rel = Math.max(1, Math.min(100, c.reliabilityPct));
  const penalty = c.activeWorkloads * 4;
  return Math.max(1, Math.floor((cap * rel) / 10) - penalty);
}

/**
 * Selects the optimal history storage provider from real storage capacity, reliability,
 * workload and capabilities (not product name alone), applying cooldown + 20% score-margin
 * hysteresis so transient blips never trigger ping-pong migrations (§16).
 */
export function selectHistoryStorageProvider(
  candidates: readonly HistoryStorageCandidate[],
  current: { readonly providerId: string; readonly generation: number; readonly selectedAtMs: number } | undefined,
  nowMs: number,
  cooldownMs = DEFAULT_COOLDOWN_MS,
): HistoryStorageSelection | undefined {
  let best: HistoryStorageCandidate | undefined;
  let bestScore = 0;
  let currentScore = 0;
  let currentHealthy = false;

  for (const c of candidates) {
    const sc = scoreCandidate(c);
    if (current && c.nodeId === current.providerId) {
      currentScore = sc;
      currentHealthy = sc > 0;
    }
    if (sc > bestScore) {
      bestScore = sc;
      best = c;
    }
  }
  if (!best) return undefined;
  if (current && currentHealthy && best.nodeId !== current.providerId) {
    const inCooldown = nowMs < current.selectedAtMs + cooldownMs;
    const marginal = bestScore * HYSTERESIS_MARGIN_DEN < currentScore * HYSTERESIS_MARGIN_NUM;
    if (inCooldown || marginal) {
      return {
        providerId: current.providerId,
        generation: current.generation,
        selectedAtMs: current.selectedAtMs,
        migrated: false,
      };
    }
  }
  if (current && best.nodeId === current.providerId) {
    return {
      providerId: current.providerId,
      generation: current.generation,
      selectedAtMs: current.selectedAtMs,
      migrated: false,
    };
  }
  return {
    providerId: best.nodeId,
    generation: (current?.generation ?? 0) + 1,
    selectedAtMs: nowMs,
    migrated: current !== undefined,
  };
}

/**
 * Origin-scoped bounded history journal serving `/api/sync/{changes,snapshot,heads,ack}`
 * for stream `history` (§16 / §25). Deduplicates by event id, tracks gaps when bounded
 * capacity forces eviction, and enforces monotonic provider generation on durable acks.
 */
export class HistoryJournal {
  private readonly events: SyncChange[] = [];
  private readonly seenIds = new Set<string>();
  private readonly maxEvents: number;
  private headSeq = 0;
  private floorSeq = 0;
  private ackedSeq = 0;
  private ackedProviderId = '';
  private ackedGeneration = 0;
  private evictedUnacked = 0;

  constructor(
    private readonly nodeId: string,
    private readonly epoch = 1,
    options?: { readonly maxEvents?: number },
  ) {
    this.maxEvents = Math.max(8, options?.maxEvents ?? DEFAULT_MAX_EVENTS);
  }

  /** Appends an event idempotently (deduplicated by origin event id). */
  append(input: HistoryEventInput): SyncChange {
    const seq = this.headSeq + 1;
    const id = input.id?.trim() || `${this.nodeId}:${this.epoch}:${seq}`;
    if (this.seenIds.has(id)) {
      const existing = this.events.find((e) => e.id === id);
      if (existing) return existing;
    }
    this.headSeq = seq;
    const change: SyncChange = {
      seq,
      id,
      kind: input.kind,
      op: 'upsert',
      at: input.at ?? Date.now(),
      value: input.value,
    };
    this.events.push(change);
    this.seenIds.add(id);

    while (this.events.length > this.maxEvents) {
      const dropped = this.events.shift();
      if (!dropped) break;
      this.seenIds.delete(dropped.id);
      this.floorSeq = dropped.seq;
      if (dropped.seq > this.ackedSeq) this.evictedUnacked += 1;
    }
    return change;
  }

  head(): {
    readonly stream: 'history';
    readonly nodeId: string;
    readonly epoch: number;
    readonly head: number;
    readonly floor: number;
    readonly ackedSeq: number;
    readonly evictedUnacked: number;
  } {
    return {
      stream: 'history',
      nodeId: this.nodeId,
      epoch: this.epoch,
      head: this.headSeq,
      floor: this.floorSeq,
      ackedSeq: this.ackedSeq,
      evictedUnacked: this.evictedUnacked,
    };
  }

  changes(query: SyncChangesQuery): SyncChangesResponse {
    const limit = Math.min(query.limit ?? SYNC_PAGE_DEFAULT, SYNC_PAGE_MAX);
    const resync = (reason: 'cursor_missing' | 'cursor_invalid' | 'epoch_changed' | 'node_changed' | 'cursor_ahead') => ({
      status: 'resync_required' as const,
      protocol: SYNC_PROTOCOL_VERSION,
      stream: 'history' as const,
      nodeId: this.nodeId,
      epoch: this.epoch,
      reason,
      head: this.headSeq,
      cursor: formatSyncCursor({
        v: SYNC_PROTOCOL_VERSION,
        stream: 'history',
        nodeId: this.nodeId,
        epoch: this.epoch,
        seq: this.headSeq,
      }),
    });

    if (!query.cursor) return resync('cursor_missing');
    const parsed = parseSyncCursor(query.cursor);
    if (!parsed || parsed.stream !== 'history') return resync('cursor_invalid');
    if (parsed.nodeId !== this.nodeId) return resync('node_changed');
    if (parsed.epoch !== this.epoch) return resync('epoch_changed');
    if (parsed.seq > this.headSeq) return resync('cursor_ahead');

    let gap: SyncGap | undefined;
    if (this.floorSeq > 0 && parsed.seq < this.floorSeq) {
      gap = { fromSeq: parsed.seq + 1, toSeq: this.floorSeq };
    }
    const kindFilter = query.kinds ? new Set(query.kinds) : undefined;
    const filtered = this.events.filter(
      (ev) => ev.seq > parsed.seq && (!kindFilter || kindFilter.has(ev.kind)),
    );
    const page = filtered.slice(0, limit);
    const hasMore = filtered.length > page.length;
    const nextSeq = page.length > 0 ? page[page.length - 1]!.seq : Math.max(parsed.seq, this.floorSeq);
    return {
      status: 'ok',
      protocol: SYNC_PROTOCOL_VERSION,
      stream: 'history',
      nodeId: this.nodeId,
      epoch: this.epoch,
      changes: page,
      next: formatSyncCursor({
        v: SYNC_PROTOCOL_VERSION,
        stream: 'history',
        nodeId: this.nodeId,
        epoch: this.epoch,
        seq: nextSeq,
      }),
      head: this.headSeq,
      hasMore,
      ...(gap ? { gap } : {}),
    };
  }

  snapshot(after?: string, limit = SYNC_PAGE_DEFAULT, kinds?: readonly string[]): SyncSnapshotPage {
    const cap = Math.min(limit, SYNC_PAGE_MAX);
    const kindFilter = kinds ? new Set(kinds) : undefined;
    const matched = this.events.filter(
      (ev) => (!kindFilter || kindFilter.has(ev.kind)) && (after === undefined || ev.id > after),
    );
    const page = matched.slice(0, cap);
    const nextAfter = matched.length > cap ? page[page.length - 1]?.id : undefined;
    return {
      status: 'ok',
      protocol: SYNC_PROTOCOL_VERSION,
      stream: 'history',
      nodeId: this.nodeId,
      epoch: this.epoch,
      cursor: formatSyncCursor({
        v: SYNC_PROTOCOL_VERSION,
        stream: 'history',
        nodeId: this.nodeId,
        epoch: this.epoch,
        seq: this.headSeq,
      }),
      records: page.map((ev) => ({ id: ev.id, kind: ev.kind, seq: ev.seq, value: ev.value })),
      ...(nextAfter !== undefined ? { after: nextAfter } : {}),
    };
  }

  /**
   * Records a durable storage provider acknowledgement and safely releases acknowledged
   * history events past the retention window. Rejects stale generations or wrong origins.
   */
  ack(ack: SyncAck, retainTail = 0): HistoryAckResult {
    const reject = (reason: string): HistoryAckResult => ({
      accepted: false,
      reason,
      ackedSeq: this.ackedSeq,
      providerId: this.ackedProviderId,
      generation: this.ackedGeneration,
      evictedCount: 0,
    });
    if (ack.stream !== 'history') return reject('unsupported_stream');
    if (!ack.providerId || ack.providerId.trim().length === 0) return reject('invalid_provider');
    if (!Number.isSafeInteger(ack.generation) || ack.generation < 1) return reject('invalid_generation');
    const parsed = parseSyncCursor(ack.cursor);
    if (!parsed || parsed.stream !== 'history' || parsed.nodeId !== this.nodeId || parsed.epoch !== this.epoch) {
      return reject('cursor_mismatch');
    }
    if (parsed.seq > this.headSeq) return reject('cursor_ahead');
    if (ack.generation < this.ackedGeneration) return reject('stale_generation');
    if (ack.generation === this.ackedGeneration && this.ackedProviderId && ack.providerId !== this.ackedProviderId) {
      return reject('provider_conflict');
    }

    this.ackedGeneration = ack.generation;
    this.ackedProviderId = ack.providerId;
    if (parsed.seq > this.ackedSeq) this.ackedSeq = parsed.seq;

    let evictedCount = 0;
    const safeLimit = Math.max(0, this.ackedSeq - Math.max(0, retainTail));
    while (this.events.length > 0 && this.events[0]!.seq <= safeLimit) {
      const removed = this.events.shift();
      if (!removed) break;
      this.seenIds.delete(removed.id);
      this.floorSeq = Math.max(this.floorSeq, removed.seq);
      evictedCount += 1;
    }
    return {
      accepted: true,
      ackedSeq: this.ackedSeq,
      providerId: this.ackedProviderId,
      generation: this.ackedGeneration,
      evictedCount,
    };
  }
}
