/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Typed ESM facade for the Haus Native Core Node-API addon.
 * Uses opaque handles, zero-copy TypedArray batching, explicit close() lifecycle cleanup,
 * and non-blocking libuv worker execution for network probes.
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DecodedDeltaEndpoint {
  readonly endpointId: number;
  readonly rev: number;
  readonly changedMask: number;
  readonly values: readonly number[];
}

export interface DecodedDeltaFrame {
  readonly homeRevision: number;
  readonly endpoints: readonly DecodedDeltaEndpoint[];
}

export interface NativeStateStats {
  readonly homeRevision: number;
  readonly deltaPacketsEmitted: number;
  readonly skippedUnchanged: number;
  readonly rejectedStale: number;
  readonly edgeEventsPreserved: number;
}

export interface NativeSchedulerStats {
  readonly enqueued: number;
  readonly executed: number;
  readonly coalesced: number;
  readonly shedBackpressure: number;
  readonly expiredTtl: number;
  readonly suppressedWanPolls: number;
}

export interface NativeRecoveryDecision {
  readonly state: string;
  readonly escalation: number;
  readonly nextRetryDelayMs: number;
  readonly credentialsPreserved: boolean;
}

export interface NativeHttpProbeResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly body: string;
}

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

interface RawNativeAddon {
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
  stateDecodeDelta(frame: Uint8Array): DecodedDeltaFrame | null;
  stateStats(handle: unknown): NativeStateStats;
  schedulerCreate(taskCap?: number, pollCap?: number): unknown;
  schedulerClose(handle: unknown): void;
  schedulerSetWan(handle: unknown, online: boolean): void;
  schedulerSetDegrade(handle: unknown, level: number): void;
  schedulerRegisterPoll(
    handle: unknown,
    endpointId: number,
    lane: number,
    safetyCritical: boolean,
    pushHealthy: boolean,
    nowMs: number,
  ): boolean;
  schedulerNotifyCommand(handle: unknown, endpointId: number, nowMs: number): void;
  schedulerNotifyUi(handle: unknown, endpointId: number, nowMs: number): void;
  schedulerRecordResult(
    handle: unknown,
    endpointId: number,
    nowMs: number,
    ok: boolean,
    stateChanged: boolean,
  ): number;
  schedulerCollectDue(handle: unknown, nowMs: number, maxOut?: number): Uint32Array;
  schedulerStats(handle: unknown): NativeSchedulerStats;
  recoveryCreate(queueCap: number, nowMs: number, seed: number, provisioned: boolean): unknown;
  recoveryClose(handle: unknown): void;
  recoveryOnFailure(handle: unknown, reason: number, nowMs: number): NativeRecoveryDecision;
  recoveryOnGotIp(handle: unknown, nowMs: number, wanReachable: boolean): string;
  cameraClassifyAdvert(serviceType: string, dt: string, ci: string): number;
  mdnsBuildQuery(serviceFqdn: string, qtype?: number): Uint8Array;
  probeHttpAsync(
    host: string,
    port: number,
    path: string,
    timeoutMs?: number,
    allowLoopback?: boolean,
  ): Promise<NativeHttpProbeResult>;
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

let cachedAddon: RawNativeAddon | null | undefined;

export function resolveNativeAddonPath(): string | null {
  const base = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(base, 'build', `${process.platform}-${process.arch}`, 'haus_native.node'),
    join(base, 'build', 'haus_native.node'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function loadNativeCore(): RawNativeAddon | null {
  if (cachedAddon !== undefined) return cachedAddon;
  const addonPath = resolveNativeAddonPath();
  if (!addonPath) {
    cachedAddon = null;
    return null;
  }
  try {
    const req = createRequire(import.meta.url);
    const loaded = req(addonPath) as RawNativeAddon;
    if (typeof loaded?.abiVersion !== 'number' || loaded.abiVersion !== 1) {
      cachedAddon = null;
      return null;
    }
    cachedAddon = loaded;
    return loaded;
  } catch {
    cachedAddon = null;
    return null;
  }
}

export function isNativeCoreAvailable(): boolean {
  return loadNativeCore() !== null;
}

export class NativeStateCache {
  private readonly addon: RawNativeAddon;
  private handle: unknown;

  constructor(endpoints = 1024) {
    const addon = loadNativeCore();
    if (!addon) throw new Error('haus_native_addon_unavailable');
    this.addon = addon;
    this.handle = addon.stateCreate(endpoints);
  }

  applyBatch(
    endpointIds: Uint32Array,
    fields: Uint8Array,
    values: Int32Array,
    edges: Uint8Array,
    nowMs: number,
  ): number {
    return this.addon.stateApplyBatch(this.handle, endpointIds, fields, values, edges, nowMs);
  }

  encodeDelta(): Uint8Array {
    return this.addon.stateEncodeDelta(this.handle);
  }

  decodeDelta(frame: Uint8Array): DecodedDeltaFrame | null {
    return this.addon.stateDecodeDelta(frame);
  }

  stats(): NativeStateStats {
    return this.addon.stateStats(this.handle);
  }

  close(): void {
    if (this.handle !== null) {
      this.addon.stateClose(this.handle);
      this.handle = null;
    }
  }
}

export class NativeNetworkScheduler {
  private readonly addon: RawNativeAddon;
  private handle: unknown;

  constructor(taskCap = 512, pollCap = 512) {
    const addon = loadNativeCore();
    if (!addon) throw new Error('haus_native_addon_unavailable');
    this.addon = addon;
    this.handle = addon.schedulerCreate(taskCap, pollCap);
  }

  setWan(online: boolean): void {
    this.addon.schedulerSetWan(this.handle, online);
  }

  setDegrade(level: number): void {
    this.addon.schedulerSetDegrade(this.handle, level);
  }

  registerPoll(
    endpointId: number,
    lane: number,
    safetyCritical: boolean,
    pushHealthy: boolean,
    nowMs: number,
  ): boolean {
    return this.addon.schedulerRegisterPoll(
      this.handle,
      endpointId,
      lane,
      safetyCritical,
      pushHealthy,
      nowMs,
    );
  }

  notifyCommand(endpointId: number, nowMs: number): void {
    this.addon.schedulerNotifyCommand(this.handle, endpointId, nowMs);
  }

  notifyUi(endpointId: number, nowMs: number): void {
    this.addon.schedulerNotifyUi(this.handle, endpointId, nowMs);
  }

  recordResult(endpointId: number, nowMs: number, ok: boolean, stateChanged: boolean): number {
    return this.addon.schedulerRecordResult(this.handle, endpointId, nowMs, ok, stateChanged);
  }

  collectDue(nowMs: number, maxOut = 256): Uint32Array {
    return this.addon.schedulerCollectDue(this.handle, nowMs, maxOut);
  }

  stats(): NativeSchedulerStats {
    return this.addon.schedulerStats(this.handle);
  }

  close(): void {
    if (this.handle !== null) {
      this.addon.schedulerClose(this.handle);
      this.handle = null;
    }
  }
}

export class NativeRecoveryFsm {
  private readonly addon: RawNativeAddon;
  private handle: unknown;

  constructor(queueCap: number, nowMs: number, seed: number, provisioned: boolean) {
    const addon = loadNativeCore();
    if (!addon) throw new Error('haus_native_addon_unavailable');
    this.addon = addon;
    this.handle = addon.recoveryCreate(queueCap, nowMs, seed, provisioned);
  }

  onFailure(reason: number, nowMs: number): NativeRecoveryDecision {
    return this.addon.recoveryOnFailure(this.handle, reason, nowMs);
  }

  onGotIp(nowMs: number, wanReachable: boolean): string {
    return this.addon.recoveryOnGotIp(this.handle, nowMs, wanReachable);
  }

  close(): void {
    if (this.handle !== null) {
      this.addon.recoveryClose(this.handle);
      this.handle = null;
    }
  }
}

export class NativeAutomationEngine {
  private readonly addon: RawNativeAddon;
  private handle: unknown;

  constructor(rulesCap = 256) {
    const addon = loadNativeCore();
    if (!addon) throw new Error('haus_native_addon_unavailable');
    this.addon = addon;
    this.handle = addon.autoCreate(rulesCap);
  }

  registerStateRule(
    ruleId: number,
    trigEp: number,
    trigProp: number,
    op: number,
    threshold: number,
    targetEp: number,
    actionId: number,
    value: number,
  ): boolean {
    return this.addon.autoRegisterStateRule(
      this.handle,
      ruleId,
      trigEp,
      trigProp,
      op,
      threshold,
      targetEp,
      actionId,
      value,
    );
  }

  unregisterRule(ruleId: number): boolean {
    return this.addon.autoUnregisterRule(this.handle, ruleId);
  }

  dispatchState(
    endpointId: number,
    propertyId: number,
    prev: number,
    next: number,
    seq: number,
    nowMs = Date.now(),
  ): NativeAutoDispatchResult {
    return this.addon.autoDispatchState(
      this.handle,
      endpointId,
      propertyId,
      prev,
      next,
      seq,
      nowMs,
    );
  }

  activeRules(): number {
    return this.addon.autoActiveRules(this.handle);
  }

  close(): void {
    if (this.handle !== null) {
      this.addon.autoClose(this.handle);
      this.handle = null;
    }
  }
}

export function nativeCameraClassifyAdvert(serviceType: string, dt = '', ci = ''): number {
  const addon = loadNativeCore();
  if (!addon) throw new Error('haus_native_addon_unavailable');
  return addon.cameraClassifyAdvert(serviceType, dt, ci);
}

export function nativeMdnsBuildQuery(serviceFqdn: string, qtype = 12): Uint8Array {
  const addon = loadNativeCore();
  if (!addon) throw new Error('haus_native_addon_unavailable');
  return addon.mdnsBuildQuery(serviceFqdn, qtype);
}

export function nativeProbeHttpAsync(
  host: string,
  port: number,
  path: string,
  timeoutMs = 2000,
  allowLoopback = false,
): Promise<NativeHttpProbeResult> {
  const addon = loadNativeCore();
  if (!addon) return Promise.reject(new Error('haus_native_addon_unavailable'));
  return addon.probeHttpAsync(host, port, path, timeoutMs, allowLoopback);
}
