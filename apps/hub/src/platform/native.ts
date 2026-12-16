/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Full Hub (NestJS) adapter over the shared C++23 Native Core Node-API addon.
 * Uses host-profile capacities (no embedded Nano ceilings), deterministic native handle
 * disposal on shutdown, and graceful fallback status when a host build lacks the compiled
 * `.node` artifact.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface NativeCoreAddon {
  readonly abiVersion: number;
  stateCreate(endpoints?: number): unknown;
  stateClose(handle: unknown): void;
  stateApplyBatch(
    handle: unknown,
    endpointIds: Uint32Array,
    fields: Uint8Array,
    values: Int32Array,
    edges: Uint8Array,
    nowMs: number,
  ): number;
  stateEncodeDelta(handle: unknown): Uint8Array;
  stateStats(handle: unknown): {
    readonly homeRevision: number;
    readonly deltaPacketsEmitted: number;
    readonly skippedUnchanged: number;
    readonly rejectedStale: number;
    readonly edgeEventsPreserved: number;
  };
  schedulerCreate(taskCap?: number, pollCap?: number): unknown;
  schedulerClose(handle: unknown): void;
  schedulerRegisterPoll(
    handle: unknown,
    endpointId: number,
    lane: number,
    safetyCritical: boolean,
    pushHealthy: boolean,
    nowMs: number,
  ): boolean;
  schedulerNotifyCommand(handle: unknown, endpointId: number, nowMs: number): void;
  schedulerRecordResult(
    handle: unknown,
    endpointId: number,
    nowMs: number,
    ok: boolean,
    stateChanged: boolean,
  ): number;
  schedulerCollectDue(handle: unknown, nowMs: number, maxOut?: number): Uint32Array;
  schedulerStats(handle: unknown): {
    readonly enqueued: number;
    readonly executed: number;
    readonly coalesced: number;
    readonly shedBackpressure: number;
    readonly expiredTtl: number;
    readonly suppressedWanPolls: number;
  };
  cameraClassifyAdvert(serviceType: string, dt: string, ci: string): number;
  probeHttpAsync(
    host: string,
    port: number,
    path: string,
    timeoutMs?: number,
    allowLoopback?: boolean,
  ): Promise<{ readonly ok: boolean; readonly statusCode: number; readonly body: string }>;
}

export interface NativeCoreSnapshot {
  readonly loaded: boolean;
  readonly abiVersion: number | null;
  readonly stateStats?: ReturnType<NativeCoreAddon['stateStats']>;
  readonly schedulerStats?: ReturnType<NativeCoreAddon['schedulerStats']>;
}

let cachedAddon: NativeCoreAddon | null | undefined;

function resolveAddonCandidates(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    resolve(here, '../../../../packages/native/bindings/node/build/haus_native.node'),
    resolve(process.cwd(), 'packages/native/bindings/node/build/haus_native.node'),
    resolve(process.cwd(), '../../packages/native/bindings/node/build/haus_native.node'),
  ];
}

export function loadHubNativeAddon(): NativeCoreAddon | null {
  if (cachedAddon !== undefined) return cachedAddon;
  for (const candidate of resolveAddonCandidates()) {
    if (!existsSync(candidate)) continue;
    try {
      const req = createRequire(import.meta.url);
      const mod = req(candidate) as NativeCoreAddon;
      if (typeof mod?.abiVersion === 'number' && mod.abiVersion === 1) {
        cachedAddon = mod;
        return mod;
      }
    } catch {
      // Try next candidate or fall back cleanly.
    }
  }
  cachedAddon = null;
  return null;
}

/**
 * Stateful host-profile native runtime bridge owned by StandaloneHomeService / HomeNetworkRuntime.
 * Maps string endpoint IDs to compact 32-bit native IDs and keeps native state/scheduler handles
 * synchronized with deterministic cleanup on dispose().
 */
export class NativeCoreBridge {
  private readonly addon: NativeCoreAddon | null;
  private stateHandle: unknown = null;
  private schedHandle: unknown = null;
  private readonly endpointIds = new Map<string, number>();
  private nextEndpointNum = 1;
  private disposed = false;

  constructor(options?: { readonly maxEndpoints?: number; readonly maxPolls?: number }) {
    this.addon = loadHubNativeAddon();
    if (this.addon) {
      this.stateHandle = this.addon.stateCreate(options?.maxEndpoints ?? 2048);
      this.schedHandle = this.addon.schedulerCreate(
        options?.maxPolls ?? 1024,
        options?.maxPolls ?? 1024,
      );
    }
  }

  isLoaded(): boolean {
    return this.addon !== null && !this.disposed;
  }

  private numericId(endpointId: string): number {
    let id = this.endpointIds.get(endpointId);
    if (id === undefined) {
      id = this.nextEndpointNum++;
      this.endpointIds.set(endpointId, id);
      if (this.addon && this.schedHandle !== null) {
        this.addon.schedulerRegisterPoll(this.schedHandle, id, 0, false, true, Date.now());
      }
    }
    return id;
  }

  recordStatePatch(
    endpointId: string,
    patch: Readonly<Record<string, unknown>>,
    nowMs = Date.now(),
  ): Uint8Array | null {
    if (!this.addon || this.stateHandle === null || this.disposed) return null;
    const ep = this.numericId(endpointId);
    const fields: number[] = [];
    const values: number[] = [];
    if (
      typeof patch.on === 'boolean' ||
      typeof patch.on_off === 'boolean' ||
      patch.state === 'on' ||
      patch.state === 'off'
    ) {
      const on = patch.on === true || patch.on_off === true || patch.state === 'on';
      fields.push(0);
      values.push(on ? 1 : 0);
    }
    if (typeof patch.brightness === 'number' && Number.isFinite(patch.brightness)) {
      fields.push(1);
      values.push(Math.round(patch.brightness));
    }
    if (typeof patch.power === 'number' && Number.isFinite(patch.power)) {
      fields.push(2);
      values.push(Math.round(patch.power));
    }
    if (typeof patch.color_temp_kelvin === 'number' && Number.isFinite(patch.color_temp_kelvin)) {
      fields.push(3);
      values.push(Math.round(patch.color_temp_kelvin));
    }
    if (fields.length === 0) return null;
    const epArr = new Uint32Array(fields.length).fill(ep);
    const fArr = new Uint8Array(fields);
    const vArr = new Int32Array(values);
    const eArr = new Uint8Array(fields.length);
    const applied = this.addon.stateApplyBatch(this.stateHandle, epArr, fArr, vArr, eArr, nowMs);
    if (applied === 0) return null;
    return this.addon.stateEncodeDelta(this.stateHandle);
  }

  notifyCommand(endpointId: string, nowMs = Date.now()): void {
    if (!this.addon || this.schedHandle === null || this.disposed) return;
    this.addon.schedulerNotifyCommand(this.schedHandle, this.numericId(endpointId), nowMs);
  }

  collectDueEndpointIds(nowMs = Date.now(), maxOut = 128): string[] {
    if (!this.addon || this.schedHandle === null || this.disposed) return [];
    const dueNums = this.addon.schedulerCollectDue(this.schedHandle, nowMs, maxOut);
    if (dueNums.length === 0) return [];
    const set = new Set<number>(dueNums);
    const out: string[] = [];
    for (const [id, num] of this.endpointIds) {
      if (set.has(num)) out.push(id);
    }
    return out;
  }

  classifyCameraAdvert(serviceType: string, dt = '', ci = ''): number | null {
    if (!this.addon || this.disposed) return null;
    return this.addon.cameraClassifyAdvert(serviceType, dt, ci);
  }

  snapshot(): NativeCoreSnapshot {
    if (!this.addon || this.disposed || this.stateHandle === null || this.schedHandle === null) {
      return { loaded: false, abiVersion: null };
    }
    return {
      loaded: true,
      abiVersion: this.addon.abiVersion,
      stateStats: this.addon.stateStats(this.stateHandle),
      schedulerStats: this.addon.schedulerStats(this.schedHandle),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.addon) {
      if (this.stateHandle !== null) {
        this.addon.stateClose(this.stateHandle);
        this.stateHandle = null;
      }
      if (this.schedHandle !== null) {
        this.addon.schedulerClose(this.schedHandle);
        this.schedHandle = null;
      }
    }
  }
}
