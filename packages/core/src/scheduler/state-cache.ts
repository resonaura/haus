/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { EDGE_EVENT_CAPABILITIES, type DeviceAvailability } from './types.js';

export type StateSource =
  'reported' | 'push' | 'poll' | 'command_confirm' | 'desired' | 'optimistic' | 'snapshot';

export interface FieldStateEntry {
  readonly value: unknown;
  readonly rev: number;
  readonly updatedAtMs: number;
  readonly sourceTimestampMs: number;
  readonly source: StateSource;
  readonly edgeSeq?: number;
}

export interface EndpointCacheRecord {
  readonly endpointId: string;
  readonly revision: number;
  readonly availability: DeviceAvailability;
  readonly availabilityUpdatedAtMs: number;
  readonly lastConfirmedAtMs: number;
  readonly fields: Readonly<Record<string, FieldStateEntry>>;
  readonly desired: Readonly<Record<string, unknown>>;
  readonly optimistic: Readonly<
    Record<string, { readonly value: unknown; readonly expiresAtMs: number }>
  >;
}

export interface EndpointDeltaPacket {
  readonly endpointId: string;
  readonly rev: number;
  readonly prevRev: number;
  readonly timestampMs: number;
  readonly availability?: DeviceAvailability;
  readonly changed: Readonly<Record<string, unknown>>;
  readonly removed?: readonly string[];
  readonly edgeEvents?: ReadonlyArray<{
    readonly property: string;
    readonly value: unknown;
    readonly seq: number;
  }>;
}

export interface LiveDeltaEnvelope {
  readonly schema: 'haus.state.sync.v1';
  readonly homeRevision: number;
  readonly mode: 'snapshot' | 'delta' | 'resync_required';
  readonly deltas: readonly EndpointDeltaPacket[];
  readonly fullStates?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly availability?: Readonly<Record<string, DeviceAvailability>>;
}

export interface StateSyncMetrics {
  readonly deltaPacketsEmitted: number;
  readonly fieldsUpdated: number;
  readonly skippedUnchangedFields: number;
  readonly rejectedStaleUpdates: number;
  readonly edgeEventsPreserved: number;
  readonly deltaBytesEmitted: number;
  readonly equivalentFullStateBytes: number;
  readonly byteSavingsRatio: number;
}

function stableEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, idx) => stableEquals(v, b[idx]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA);
    const keysB = Object.keys(recB);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => Object.hasOwn(recB, k) && stableEquals(recA[k], recB[k]));
  }
  return false;
}

interface MutableEndpointState {
  endpointId: string;
  revision: number;
  /** Home revision of the endpoint's latest change; orders the compacted live-state stream. */
  homeRevisionAt: number;
  availability: DeviceAvailability;
  availabilityUpdatedAtMs: number;
  lastConfirmedAtMs: number;
  fields: Map<string, FieldStateEntry>;
  desired: Map<string, unknown>;
  optimistic: Map<string, { value: unknown; expiresAtMs: number }>;
}

export class UnifiedDeviceStateCache {
  private readonly now: () => number;
  private readonly maxReplayEntries: number;
  private readonly defaultStaleAfterMs: number;
  private readonly endpoints = new Map<string, MutableEndpointState>();
  private readonly replayLog: Array<{ homeRevision: number; packet: EndpointDeltaPacket }> = [];

  private homeRevision = 0;
  private oldestReplayRevision = 0;
  private edgeSeqCounter = 0;
  private metrics = {
    deltaPacketsEmitted: 0,
    fieldsUpdated: 0,
    skippedUnchangedFields: 0,
    rejectedStaleUpdates: 0,
    edgeEventsPreserved: 0,
    deltaBytesEmitted: 0,
    equivalentFullStateBytes: 0,
  };

  constructor(options?: {
    now?: () => number;
    maxReplayEntries?: number;
    defaultStaleAfterMs?: number;
  }) {
    this.now = options?.now ?? (() => Date.now());
    this.maxReplayEntries = Math.max(2, options?.maxReplayEntries ?? 2048);
    this.defaultStaleAfterMs = Math.max(1_000, options?.defaultStaleAfterMs ?? 180_000);
  }

  getHomeRevision(): number {
    return this.homeRevision;
  }

  private ensureEndpoint(endpointId: string, nowMs: number): MutableEndpointState {
    let entry = this.endpoints.get(endpointId);
    if (!entry) {
      entry = {
        endpointId,
        revision: 0,
        homeRevisionAt: 0,
        availability: 'unknown',
        availabilityUpdatedAtMs: nowMs,
        lastConfirmedAtMs: 0,
        fields: new Map(),
        desired: new Map(),
        optimistic: new Map(),
      };
      this.endpoints.set(endpointId, entry);
    }
    return entry;
  }

  applyReported(
    endpointId: string,
    patch: Readonly<Record<string, unknown>>,
    options?: {
      source?: StateSource;
      sourceTimestampMs?: number;
      availability?: DeviceAvailability;
      removedFields?: readonly string[];
    },
  ): EndpointDeltaPacket | undefined {
    const nowMs = this.now();
    const srcTs = options?.sourceTimestampMs ?? nowMs;
    const source = options?.source ?? 'reported';
    const ep = this.ensureEndpoint(endpointId, nowMs);

    const changed: Record<string, unknown> = {};
    const removed: string[] = [];
    const edgeEvents: Array<{ property: string; value: unknown; seq: number }> = [];

    for (const [prop, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const existing = ep.fields.get(prop);
      if (existing && srcTs < existing.sourceTimestampMs) {
        this.metrics.rejectedStaleUpdates += 1;
        continue;
      }

      const isEdge = EDGE_EVENT_CAPABILITIES.has(prop);
      if (!isEdge && existing && stableEquals(existing.value, value)) {
        this.metrics.skippedUnchangedFields += 1;
        // Refresh confirmation timestamps silently without emitting redundant delta bytes.
        ep.fields.set(prop, {
          ...existing,
          updatedAtMs: nowMs,
          sourceTimestampMs: Math.max(existing.sourceTimestampMs, srcTs),
          source,
        });
        continue;
      }

      const nextRev = ep.revision + 1;
      const nextEdgeSeq = isEdge ? ++this.edgeSeqCounter : undefined;
      if (isEdge) this.metrics.edgeEventsPreserved += 1;

      ep.fields.set(prop, {
        value,
        rev: nextRev,
        updatedAtMs: nowMs,
        sourceTimestampMs: srcTs,
        source,
        edgeSeq: nextEdgeSeq,
      });

      const desiredVal = ep.desired.get(prop);
      if (desiredVal !== undefined && stableEquals(desiredVal, value)) {
        ep.desired.delete(prop);
      }
      ep.optimistic.delete(prop);

      changed[prop] = value;
      if (nextEdgeSeq !== undefined) {
        edgeEvents.push({ property: prop, value, seq: nextEdgeSeq });
      }
      this.metrics.fieldsUpdated += 1;
    }

    if (options?.removedFields) {
      for (const prop of options.removedFields) {
        if (ep.fields.delete(prop)) {
          ep.desired.delete(prop);
          ep.optimistic.delete(prop);
          removed.push(prop);
        }
      }
    }

    let availabilityChanged: DeviceAvailability | undefined;
    const nextAvailability = options?.availability ?? 'online';
    if (nextAvailability !== ep.availability) {
      ep.availability = nextAvailability;
      ep.availabilityUpdatedAtMs = nowMs;
      availabilityChanged = nextAvailability;
    }
    if (nextAvailability === 'online') {
      ep.lastConfirmedAtMs = nowMs;
    }

    const hasDiff =
      Object.keys(changed).length > 0 || removed.length > 0 || availabilityChanged !== undefined;
    if (!hasDiff) return undefined;

    const prevRev = ep.revision;
    ep.revision += 1;
    this.homeRevision += 1;
    ep.homeRevisionAt = this.homeRevision;

    const packet: EndpointDeltaPacket = {
      endpointId,
      rev: ep.revision,
      prevRev,
      timestampMs: nowMs,
      ...(availabilityChanged ? { availability: availabilityChanged } : {}),
      changed,
      ...(removed.length > 0 ? { removed } : {}),
      ...(edgeEvents.length > 0 ? { edgeEvents } : {}),
    };

    this.recordReplay(this.homeRevision, packet, ep);
    return packet;
  }

  setAvailability(
    endpointId: string,
    availability: DeviceAvailability,
  ): EndpointDeltaPacket | undefined {
    const nowMs = this.now();
    const ep = this.ensureEndpoint(endpointId, nowMs);
    if (ep.availability === availability) return undefined;
    const prevRev = ep.revision;
    ep.availability = availability;
    ep.availabilityUpdatedAtMs = nowMs;
    if (availability === 'online') ep.lastConfirmedAtMs = nowMs;
    ep.revision += 1;
    this.homeRevision += 1;
    ep.homeRevisionAt = this.homeRevision;

    const packet: EndpointDeltaPacket = {
      endpointId,
      rev: ep.revision,
      prevRev,
      timestampMs: nowMs,
      availability,
      changed: {},
    };
    this.recordReplay(this.homeRevision, packet, ep);
    return packet;
  }

  setDesired(endpointId: string, desiredPatch: Readonly<Record<string, unknown>>): void {
    const ep = this.ensureEndpoint(endpointId, this.now());
    for (const [k, v] of Object.entries(desiredPatch)) {
      if (v === undefined) ep.desired.delete(k);
      else ep.desired.set(k, v);
    }
  }

  applyOptimistic(
    endpointId: string,
    patch: Readonly<Record<string, unknown>>,
    ttlMs = 3_000,
  ): void {
    const nowMs = this.now();
    const ep = this.ensureEndpoint(endpointId, nowMs);
    const expiresAtMs = nowMs + Math.max(100, ttlMs);
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) ep.optimistic.set(k, { value: v, expiresAtMs });
    }
  }

  /** Effective UI state merging reported + active non-expired optimistic overlays. */
  getEffectiveState(endpointId: string): Record<string, unknown> {
    const ep = this.endpoints.get(endpointId);
    if (!ep) return {};
    const nowMs = this.now();
    const out: Record<string, unknown> = {};
    for (const [k, entry] of ep.fields.entries()) {
      out[k] = entry.value;
    }
    for (const [k, opt] of ep.optimistic.entries()) {
      if (opt.expiresAtMs > nowMs) out[k] = opt.value;
      else ep.optimistic.delete(k);
    }
    return out;
  }

  getReportedState(endpointId: string): Record<string, unknown> {
    const ep = this.endpoints.get(endpointId);
    if (!ep) return {};
    const out: Record<string, unknown> = {};
    for (const [k, entry] of ep.fields.entries()) out[k] = entry.value;
    return out;
  }

  getEndpointRevision(endpointId: string): number {
    return this.endpoints.get(endpointId)?.revision ?? 0;
  }

  isEndpointStale(endpointId: string, maxStalenessMs = this.defaultStaleAfterMs): boolean {
    const ep = this.endpoints.get(endpointId);
    if (!ep) return true;
    if (ep.lastConfirmedAtMs <= 0) return true;
    return this.now() - ep.lastConfirmedAtMs > maxStalenessMs;
  }

  getRecord(endpointId: string): EndpointCacheRecord | undefined {
    const ep = this.endpoints.get(endpointId);
    if (!ep) return undefined;
    const fields: Record<string, FieldStateEntry> = {};
    for (const [k, v] of ep.fields.entries()) fields[k] = v;
    const desired: Record<string, unknown> = {};
    for (const [k, v] of ep.desired.entries()) desired[k] = v;
    const optimistic: Record<string, { readonly value: unknown; readonly expiresAtMs: number }> =
      {};
    for (const [k, v] of ep.optimistic.entries()) optimistic[k] = v;
    return {
      endpointId: ep.endpointId,
      revision: ep.revision,
      availability: ep.availability,
      availabilityUpdatedAtMs: ep.availabilityUpdatedAtMs,
      lastConfirmedAtMs: ep.lastConfirmedAtMs,
      fields,
      desired,
      optimistic,
    };
  }

  /**
   * Endpoints whose latest change is newer than `sinceHomeRevision`, oldest first, at most `limit`.
   * Each endpoint appears once with its current flat state: the compacted form of the replay log
   * used by the Haus Sync Protocol `state` stream (Phase 78 §25).
   */
  changedSince(
    sinceHomeRevision: number,
    limit: number,
  ): Array<{
    readonly endpointId: string;
    readonly homeRevision: number;
    readonly availability: DeviceAvailability;
    readonly updatedAtMs: number;
    readonly state: Record<string, unknown>;
  }> {
    const changed = [...this.endpoints.values()]
      .filter((ep) => ep.homeRevisionAt > sinceHomeRevision)
      .sort((a, b) => a.homeRevisionAt - b.homeRevisionAt)
      .slice(0, Math.max(0, limit));
    return changed.map((ep) => ({
      endpointId: ep.endpointId,
      homeRevision: ep.homeRevisionAt,
      availability: ep.availability,
      updatedAtMs: Math.max(
        ep.availabilityUpdatedAtMs,
        ...[...ep.fields.values()].map((entry) => entry.updatedAtMs),
      ),
      state: Object.fromEntries([...ep.fields].map(([key, entry]) => [key, entry.value])),
    }));
  }

  buildSnapshot(): LiveDeltaEnvelope {
    const fullStates: Record<string, Record<string, unknown>> = {};
    const availability: Record<string, DeviceAvailability> = {};
    for (const [epId, ep] of this.endpoints.entries()) {
      const flat: Record<string, unknown> = {};
      for (const [k, entry] of ep.fields.entries()) flat[k] = entry.value;
      fullStates[epId] = flat;
      availability[epId] = ep.availability;
    }
    return {
      schema: 'haus.state.sync.v1',
      homeRevision: this.homeRevision,
      mode: 'snapshot',
      deltas: [],
      fullStates,
      availability,
    };
  }

  buildReplaySince(sinceRevision: number): LiveDeltaEnvelope {
    if (sinceRevision < 0 || sinceRevision > this.homeRevision) {
      return {
        ...this.buildSnapshot(),
        mode: 'resync_required',
      };
    }
    if (sinceRevision === this.homeRevision) {
      return {
        schema: 'haus.state.sync.v1',
        homeRevision: this.homeRevision,
        mode: 'delta',
        deltas: [],
      };
    }
    if (
      sinceRevision < this.oldestReplayRevision - 1 &&
      this.replayLog.length >= this.maxReplayEntries
    ) {
      return {
        ...this.buildSnapshot(),
        mode: 'resync_required',
      };
    }
    const deltas = this.replayLog
      .filter((entry) => entry.homeRevision > sinceRevision)
      .map((entry) => entry.packet);
    return {
      schema: 'haus.state.sync.v1',
      homeRevision: this.homeRevision,
      mode: 'delta',
      deltas,
    };
  }

  getMetrics(): StateSyncMetrics {
    const eq = this.metrics.equivalentFullStateBytes;
    const em = this.metrics.deltaBytesEmitted;
    return {
      ...this.metrics,
      byteSavingsRatio: eq > 0 ? Math.max(0, Math.round(((eq - em) / eq) * 10_000) / 10_000) : 0,
    };
  }

  private recordReplay(
    homeRev: number,
    packet: EndpointDeltaPacket,
    ep: MutableEndpointState,
  ): void {
    this.replayLog.push({ homeRevision: homeRev, packet });
    if (this.replayLog.length > this.maxReplayEntries) {
      this.replayLog.shift();
      this.oldestReplayRevision = this.replayLog[0]?.homeRevision ?? homeRev;
    } else if (this.oldestReplayRevision === 0) {
      this.oldestReplayRevision = homeRev;
    }

    this.metrics.deltaPacketsEmitted += 1;
    const deltaJson = JSON.stringify(packet);
    const fullFlat: Record<string, unknown> = {};
    for (const [k, v] of ep.fields.entries()) fullFlat[k] = v.value;
    const fullJson = JSON.stringify({
      endpointId: ep.endpointId,
      rev: ep.revision,
      state: fullFlat,
    });
    this.metrics.deltaBytesEmitted += deltaJson.length;
    this.metrics.equivalentFullStateBytes += Math.max(fullJson.length, deltaJson.length);
  }
}
