/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Full Hub (NestJS) adapter over the shared C++23 Native Core Node-API addon.
 * Resolves `@haus/native` package-relatively (working identically in monorepo checkouts and
 * deployed Docker `/prod/hub` trees) and avoids shadow-mirroring TypeScript state caches.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface NativeAutoCommand {
  readonly dedupKey: number;
  readonly endpointId: number;
  readonly actionId: number;
  readonly value: number;
  readonly idempotent: boolean;
}

export interface NativeAutoDispatchResult {
  readonly triggered: number;
  readonly commands: readonly NativeAutoCommand[];
}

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
  stateDecodeDelta(frame: Uint8Array): {
    readonly homeRevision: number;
    readonly endpoints: readonly {
      readonly endpointId: number;
      readonly rev: number;
      readonly changedMask: number;
      readonly values: readonly number[];
    }[];
  } | null;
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
  mdnsBuildQuery(serviceFqdn: string, qtype?: number): Uint8Array;
  probeHttpAsync(
    host: string,
    port: number,
    path: string,
    timeoutMs?: number,
    allowLoopback?: boolean,
  ): Promise<{ readonly ok: boolean; readonly statusCode: number; readonly body: string }>;
  autoCreate(rulesCap?: number): unknown;
  autoClose(handle: unknown): void;
  autoRegisterStateRule(
    handle: unknown,
    ruleId: number,
    trigEp: number,
    trigProp: number,
    op: number,
    threshold: number,
    targetEp: number,
    actionId: number,
    value: number,
  ): boolean;
  autoUnregisterRule(handle: unknown, ruleId: number): boolean;
  autoDispatchState(
    handle: unknown,
    endpointId: number,
    propertyId: number,
    prev: number,
    next: number,
    seq: number,
    nowMs: number,
  ): NativeAutoDispatchResult;
  autoActiveRules(handle: unknown): number;
}

export interface NativeCoreSnapshot {
  readonly loaded: boolean;
  readonly abiVersion: number | null;
  readonly archTag: string;
  readonly addonPath: string | null;
  readonly shadowMirroringEnabled: false;
}

let cachedAddon: NativeCoreAddon | null | undefined;
let cachedPath: string | null = null;

function resolveAddonCandidates(): string[] {
  const archTag = `${process.platform}-${process.arch}`;
  const out: string[] = [];
  const req = createRequire(import.meta.url);
  try {
    const pkgDir = dirname(req.resolve('@haus/native/package.json'));
    out.push(join(pkgDir, 'bindings/node/build', archTag, 'haus_native.node'));
    out.push(join(pkgDir, 'bindings/node/build/haus_native.node'));
  } catch {
    // Workspace fallback when @haus/native is not linked into node_modules.
  }
  const here = dirname(fileURLToPath(import.meta.url));
  out.push(
    resolve(here, '../../../../packages/native/bindings/node/build', archTag, 'haus_native.node'),
  );
  out.push(resolve(here, '../../../../packages/native/bindings/node/build/haus_native.node'));
  return out;
}

export function loadHubNativeAddon(): NativeCoreAddon | null {
  if (cachedAddon !== undefined) return cachedAddon;
  const req = createRequire(import.meta.url);
  for (const candidate of resolveAddonCandidates()) {
    if (!existsSync(candidate)) continue;
    try {
      const mod = req(candidate) as NativeCoreAddon;
      if (typeof mod?.abiVersion === 'number' && mod.abiVersion === 1) {
        cachedAddon = mod;
        cachedPath = candidate;
        return mod;
      }
    } catch {
      // Try next arch/path candidate.
    }
  }
  cachedAddon = null;
  cachedPath = null;
  return null;
}

export interface SingleOwnerAutomationHandle {
  registerStateRule(
    ruleId: number,
    trigEp: number,
    trigProp: number,
    op: number,
    threshold: number,
    targetEp: number,
    actionId: number,
    value: number,
  ): boolean;
  unregisterRule(ruleId: number): boolean;
  dispatchState(
    endpointId: number,
    propertyId: number,
    prev: number,
    next: number,
    seq: number,
    nowMs?: number,
  ): NativeAutoDispatchResult;
  activeRules(): number;
  close(): void;
}

/**
 * Full Hub native core facade (Phase 78 Wave 1 §4).
 * Does NOT shadow-mirror TypeScript state caches; exposes stateless canonical native classifiers,
 * non-blocking libuv HTTP probes, and explicit single-owner handles (automation / delta codec).
 */
export class NativeCoreBridge {
  private readonly addon: NativeCoreAddon | null;
  private disposed = false;

  constructor() {
    this.addon = loadHubNativeAddon();
  }

  isLoaded(): boolean {
    return this.addon !== null && !this.disposed;
  }

  classifyCameraAdvert(serviceType: string, dt = '', ci = ''): number | null {
    if (!this.addon || this.disposed) return null;
    return this.addon.cameraClassifyAdvert(serviceType, dt, ci);
  }

  buildMdnsQuery(serviceFqdn: string, qtype = 12): Uint8Array | null {
    if (!this.addon || this.disposed) return null;
    return this.addon.mdnsBuildQuery(serviceFqdn, qtype);
  }

  probeHttpAsync(
    host: string,
    port: number,
    path: string,
    timeoutMs = 2000,
    allowLoopback = false,
  ): Promise<{ readonly ok: boolean; readonly statusCode: number; readonly body: string }> | null {
    if (!this.addon || this.disposed) return null;
    return this.addon.probeHttpAsync(host, port, path, timeoutMs, allowLoopback);
  }

  createAutomationEngine(rulesCap = 256): SingleOwnerAutomationHandle | null {
    if (!this.addon || this.disposed) return null;
    const addon = this.addon;
    let handle: unknown = addon.autoCreate(rulesCap);
    return {
      registerStateRule: (r, te, tp, op, thr, target, act, val) =>
        addon.autoRegisterStateRule(handle, r, te, tp, op, thr, target, act, val),
      unregisterRule: (r) => addon.autoUnregisterRule(handle, r),
      dispatchState: (ep, prop, prev, next, seq, nowMs = Date.now()) =>
        addon.autoDispatchState(handle, ep, prop, prev, next, seq, nowMs),
      activeRules: () => addon.autoActiveRules(handle),
      close: () => {
        if (handle !== null) {
          addon.autoClose(handle);
          handle = null;
        }
      },
    };
  }

  snapshot(): NativeCoreSnapshot {
    return {
      loaded: this.isLoaded(),
      abiVersion: this.isLoaded() ? (this.addon?.abiVersion ?? null) : null,
      archTag: `${process.platform}-${process.arch}`,
      addonPath: this.isLoaded() ? cachedPath : null,
      shadowMirroringEnabled: false,
    };
  }

  dispose(): void {
    this.disposed = true;
  }
}
