/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Consolidated Govee core combining Govee2MQTT lighting semantics (MIT) and
 * Homebridge Govee non-light appliance/sensor handlers (MIT) under one registry.
 */

import type { HausDevice } from '../../device/types.js';
import {
  ProviderQuotaTracker,
  assertSecureCloudEndpoint,
  type CloudActionOutcome,
} from '../cloud.js';
import {
  runSafeGoveeMigration,
  type GoveeLegacyMigrationItem,
  type GoveeMigrationAmbiguity,
  type GoveeMigrationCheckpoint,
} from './migration.js';
import {
  buildGoveeCloudCapability,
  buildGoveeLanPayload,
  projectGoveeDeviceToHaus,
  type GoveeCommand,
  type GoveeDeviceRecord,
  type GoveeTransportKind,
} from './protocol.js';
import {
  canonicalGoveeDeviceId,
  normalizeGoveeMac,
  normalizeGoveeSku,
  resolveGoveeSkuCapabilities,
} from './skus.js';

export type { GoveeCommand, GoveeDeviceRecord, GoveeTransportKind } from './protocol.js';
export type {
  GoveeLegacyMetadata,
  GoveeLegacyMigrationItem,
  GoveeMigrationAmbiguity,
  GoveeMigrationCheckpoint,
} from './migration.js';
export {
  buildGoveeCloudCapability,
  buildGoveeLanPayload,
  projectGoveeDeviceToHaus,
} from './protocol.js';

export interface GoveeLanDiscoveryEvent {
  readonly ip: string;
  readonly device: string;
  readonly sku: string;
  readonly bleVersionHard?: string;
  readonly wifiVersionHard?: string;
}

export interface GoveeLanPort {
  start(): Promise<void>;
  stop(): Promise<void>;
  scan(): Promise<readonly GoveeLanDiscoveryEvent[]>;
  sendCommand(ip: string, payload: Record<string, unknown>): Promise<boolean>;
  queryStatus?(ip: string): Promise<Record<string, unknown> | undefined>;
}

export interface GoveeCloudDeviceRecord {
  readonly device: string;
  readonly sku: string;
  readonly deviceName?: string;
  readonly capabilities?: ReadonlyArray<Record<string, unknown>>;
}

export interface GoveeBlePort {
  sendCommand(mac: string, sku: string, command: GoveeCommand): Promise<boolean>;
}

export interface GoveeCommandResult {
  readonly ok: boolean;
  readonly outcome?: CloudActionOutcome;
  readonly transportUsed?: GoveeTransportKind;
  readonly requiresInternet: boolean;
  readonly deduped?: boolean;
  readonly retryAfterMs?: number;
  readonly error?: string;
}

export interface GoveeMigrationReport {
  readonly migratedCount: number;
  readonly deduplicatedCount: number;
  readonly skippedCount?: number;
  readonly aliases: ReadonlyArray<{ readonly legacyId: string; readonly canonicalId: string }>;
  readonly preservedRooms: Readonly<Record<string, string>>;
  readonly preservedNames?: Readonly<Record<string, string>>;
  readonly preservedFavorites?: ReadonlyArray<string>;
  readonly ambiguous?: ReadonlyArray<GoveeMigrationAmbiguity>;
  readonly checkpoint?: GoveeMigrationCheckpoint;
}

export interface HausGoveeCoreOptions {
  readonly allowBle?: boolean;
  readonly allowInsecureLoopback?: boolean;
  readonly apiKey?: string;
  readonly cloudBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly lan?: GoveeLanPort;
  readonly ble?: GoveeBlePort;
  readonly dailyCloudQuota?: number;
  readonly minCloudCommandGapMs?: number;
  readonly sleepFn?: (ms: number) => Promise<void>;
}

const DEFAULT_CLOUD_BASE = 'https://openapi.api.govee.com';

/** Single consolidated HAUS Govee engine: one registry, zero UDP conflicts, lazy transports. */
export class HausGoveeCore {
  private readonly devices = new Map<string, GoveeDeviceRecord>();
  private readonly aliases = new Map<string, string>();
  private readonly lastCmdFingerprint = new Map<string, { key: string; at: number }>();
  private readonly lastCloudSendAt = new Map<string, number>();
  private readonly allowBle: boolean;
  private readonly cloudBaseUrl: string;
  private readonly dailyCloudQuota: number;
  private readonly minCloudCommandGapMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly quota: ProviderQuotaTracker;
  private readonly subscriptions = new Set<string>();
  private apiKey?: string;
  private lanStarted = false;

  constructor(private readonly options: HausGoveeCoreOptions = {}) {
    this.allowBle = options.allowBle ?? true;
    this.apiKey = options.apiKey;
    this.cloudBaseUrl = assertSecureCloudEndpoint(options.cloudBaseUrl ?? DEFAULT_CLOUD_BASE, {
      allowLoopbackHttp: options.allowInsecureLoopback,
    });
    this.dailyCloudQuota = options.dailyCloudQuota ?? 9500;
    this.minCloudCommandGapMs = options.minCloudCommandGapMs ?? 450;
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.quota = new ProviderQuotaTracker(this.dailyCloudQuota);
  }

  setApiKey(apiKey: string | undefined): void {
    this.apiKey = apiKey?.trim() || undefined;
  }

  isLanActive(): boolean {
    return this.lanStarted;
  }

  getCloudRequestCount(): number {
    return this.quota.getStats().requestsToday;
  }

  /** Resolves the single authoritative route for a specific capability command without conflating LAN & cloud. */
  resolveCapabilityRoute(
    idOrAlias: string,
    cmd: GoveeCommand,
  ): { readonly transport: GoveeTransportKind | 'unavailable'; readonly requiresInternet: boolean; readonly reason?: string } {
    const dev = this.getDevice(idOrAlias);
    if (!dev) return { transport: 'unavailable', requiresInternet: false, reason: 'device_not_found' };
    const lanPayload = buildGoveeLanPayload(cmd);
    if (dev.lanIp && dev.capabilities.supportsLan && lanPayload && this.options.lan) {
      return { transport: 'lan', requiresInternet: false };
    }
    if (dev.capabilities.supportsCloud && this.apiKey && this.options.fetchFn) {
      return { transport: 'cloud', requiresInternet: true };
    }
    if (this.allowBle && dev.capabilities.supportsBle && this.options.ble) {
      return { transport: 'ble', requiresInternet: false };
    }
    return {
      transport: 'unavailable',
      requiresInternet: !lanPayload,
      reason:
        dev.capabilities.bleOnly && !this.allowBle ? 'ble_unsupported_on_nano' : 'no_available_transport',
    };
  }

  /** Subscribes to device events only when the device advertises event/cloud capability (no duplicate subs). */
  subscribeDeviceEvents(idOrAlias: string): { readonly subscribed: boolean; readonly alreadySubscribed?: boolean; readonly reason?: string } {
    const dev = this.getDevice(idOrAlias);
    if (!dev) return { subscribed: false, reason: 'device_not_found' };
    if (!dev.capabilities.supportsCloud || !this.apiKey) {
      return { subscribed: false, reason: 'capability_or_auth_unavailable' };
    }
    if (this.subscriptions.has(dev.id)) return { subscribed: true, alreadySubscribed: true };
    this.subscriptions.add(dev.id);
    return { subscribed: true };
  }

  listDevices(): readonly GoveeDeviceRecord[] {
    return Array.from(this.devices.values());
  }

  resolveId(idOrAlias: string): string {
    return this.aliases.get(idOrAlias) ?? canonicalGoveeDeviceId(idOrAlias);
  }

  getDevice(idOrAlias: string): GoveeDeviceRecord | undefined {
    const cid = this.resolveId(idOrAlias);
    return this.devices.get(cid);
  }

  /** Upserts a Govee device from LAN, Cloud, or BLE into one deduplicated canonical entry. */
  upsertDevice(input: {
    readonly rawId: string;
    readonly sku: string;
    readonly name?: string;
    readonly lanIp?: string;
    readonly cloudDeviceId?: string;
    readonly transport: GoveeTransportKind;
    readonly roomId?: string;
    readonly legacyId?: string;
    readonly initialState?: Record<string, unknown>;
  }): GoveeDeviceRecord {
    const mac = normalizeGoveeMac(input.rawId) ?? input.rawId.trim().toUpperCase();
    const id = canonicalGoveeDeviceId(mac);
    const prev = this.devices.get(id);
    const sku = normalizeGoveeSku(input.sku || prev?.sku || 'H6006');
    const capabilities = resolveGoveeSkuCapabilities(sku);
    const transportSet = new Set<GoveeTransportKind>(prev?.transports ?? []);
    if (input.transport !== 'ble' || this.allowBle) {
      transportSet.add(input.transport);
    }
    const legacySet = new Set<string>(prev?.legacyIds ?? []);
    if (input.legacyId && input.legacyId !== id) {
      legacySet.add(input.legacyId);
      this.aliases.set(input.legacyId, id);
    }
    const record: GoveeDeviceRecord = {
      id,
      mac,
      sku,
      name: input.name || prev?.name || `Govee ${sku}`,
      capabilities,
      lanIp: input.lanIp ?? prev?.lanIp,
      cloudDeviceId: input.cloudDeviceId ?? prev?.cloudDeviceId ?? input.rawId,
      transports: Array.from(transportSet),
      state: { ...prev?.state, ...input.initialState },
      roomId: prev?.roomId ?? input.roomId,
      legacyIds: Array.from(legacySet),
      updatedAt: Date.now(),
    };
    this.devices.set(id, record);
    return record;
  }

  /** Lazily starts LAN UDP transport and merges discovered devices into the single registry. */
  async discoverLan(): Promise<readonly GoveeDeviceRecord[]> {
    if (!this.options.lan) return [];
    if (!this.lanStarted) {
      await this.options.lan.start();
      this.lanStarted = true;
    }
    const found = await this.options.lan.scan();
    return found.map((ev) =>
      this.upsertDevice({
        rawId: ev.device,
        sku: ev.sku,
        lanIp: ev.ip,
        transport: 'lan',
      }),
    );
  }

  /** Lazily enumerates Govee OpenAPI v2 devices (rate-limited, respects Retry-After). */
  async syncCloudDevices(nowMs = Date.now()): Promise<readonly GoveeDeviceRecord[]> {
    if (!this.apiKey || !this.options.fetchFn) return [];
    const gate = this.quota.canSend(nowMs);
    if (!gate.allowed) {
      throw new Error(gate.reason === 'cooldown_active' ? 'govee_cloud_cooldown' : 'govee_cloud_rate_limit');
    }
    this.quota.recordAttempt(nowMs);
    const res = await this.options.fetchFn(`${this.cloudBaseUrl}/router/api/v1/user/devices`, {
      method: 'GET',
      redirect: 'error',
      headers: { 'Govee-API-Key': this.apiKey, Accept: 'application/json' },
    });
    if (res.status === 429) {
      this.quota.recordRateLimit(res.headers.get('retry-after'), nowMs);
      throw new Error('govee_cloud_http_429');
    }
    if (res.status >= 500) {
      this.quota.recordTransientFailure(nowMs);
      throw new Error(`govee_cloud_http_${res.status}`);
    }
    if (!res.ok) throw new Error(`govee_cloud_http_${res.status}`);
    this.quota.recordSuccess();
    const body = (await res.json()) as { data?: readonly GoveeCloudDeviceRecord[] };
    const out: GoveeDeviceRecord[] = [];
    for (const row of body.data ?? []) {
      out.push(
        this.upsertDevice({
          rawId: row.device,
          sku: row.sku,
          name: row.deviceName,
          cloudDeviceId: row.device,
          transport: 'cloud',
        }),
      );
    }
    return out;
  }

  /** Dispatches command via single selected route (never blindly racing LAN→Cloud on uncertain failure). */
  async executeCommand(
    idOrAlias: string,
    cmd: GoveeCommand,
    nowMs = Date.now(),
  ): Promise<GoveeCommandResult> {
    const dev = this.getDevice(idOrAlias);
    if (!dev) return { ok: false, outcome: 'failed', requiresInternet: false, error: 'device_not_found' };

    // Deduplicate identical burst commands within 150 ms to avoid duplicate LAN/Cloud traffic.
    const fp = JSON.stringify(cmd);
    const prevCmd = this.lastCmdFingerprint.get(dev.id);
    if (prevCmd && prevCmd.key === fp && nowMs - prevCmd.at < 150) {
      return { ok: true, outcome: 'accepted', requiresInternet: false, deduped: true };
    }
    this.lastCmdFingerprint.set(dev.id, { key: fp, at: nowMs });

    const route = this.resolveCapabilityRoute(dev.id, cmd);
    if (route.transport === 'lan' && dev.lanIp && this.options.lan) {
      const lanPayload = buildGoveeLanPayload(cmd)!;
      if (!this.lanStarted) {
        await this.options.lan.start();
        this.lanStarted = true;
      }
      try {
        const sent = await this.options.lan.sendCommand(dev.lanIp, lanPayload);
        if (sent) {
          this.applyOptimisticState(dev, cmd);
          return { ok: true, outcome: 'confirmed', transportUsed: 'lan', requiresInternet: false };
        }
        return { ok: false, outcome: 'uncertain', transportUsed: 'lan', requiresInternet: false, error: 'govee_lan_uncertain' };
      } catch {
        // Never blindly replay a possibly delivered LAN write through the cloud.
        return { ok: false, outcome: 'uncertain', transportUsed: 'lan', requiresInternet: false, error: 'govee_lan_error' };
      }
    }

    if (route.transport === 'cloud' && this.apiKey && this.options.fetchFn) {
      const gate = this.quota.canSend(nowMs);
      if (!gate.allowed) {
        return {
          ok: false,
          outcome: 'failed',
          requiresInternet: true,
          retryAfterMs: gate.retryAfterMs,
          error: gate.reason === 'cooldown_active' ? 'govee_cloud_cooldown' : 'govee_cloud_rate_limit',
        };
      }
      const prevCloudAt = this.lastCloudSendAt.get(dev.id);
      if (prevCloudAt !== undefined && this.minCloudCommandGapMs > 0) {
        const waitMs = this.minCloudCommandGapMs - (nowMs - prevCloudAt);
        if (waitMs > 0) await this.sleepFn(waitMs);
      }
      this.lastCloudSendAt.set(dev.id, Math.max(nowMs, Date.now()));
      this.quota.recordAttempt(nowMs);
      const cap = buildGoveeCloudCapability(cmd);
      try {
        const res = await this.options.fetchFn(`${this.cloudBaseUrl}/router/api/v1/device/control`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Govee-API-Key': this.apiKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requestId: `${dev.mac}-${nowMs}`,
            payload: {
              sku: dev.sku,
              device: dev.cloudDeviceId ?? dev.mac,
              capability: cap,
            },
          }),
        });
        if (res.status === 429) {
          const retryAfterMs = this.quota.recordRateLimit(res.headers.get('retry-after'), nowMs);
          return { ok: false, outcome: 'failed', requiresInternet: true, retryAfterMs, error: 'govee_cloud_http_429' };
        }
        if (res.status >= 500) {
          const retryAfterMs = this.quota.recordTransientFailure(nowMs);
          return { ok: false, outcome: 'uncertain', requiresInternet: true, retryAfterMs, error: `govee_cloud_http_${res.status}` };
        }
        if (res.ok) {
          this.quota.recordSuccess();
          this.applyOptimisticState(dev, cmd);
          return { ok: true, outcome: 'accepted', transportUsed: 'cloud', requiresInternet: true };
        }
        return { ok: false, outcome: 'failed', requiresInternet: true, error: `govee_cloud_http_${res.status}` };
      } catch {
        return { ok: false, outcome: 'uncertain', requiresInternet: true, error: 'govee_cloud_transport_error' };
      }
    }

    if (route.transport === 'ble' && this.options.ble) {
      const ok = await this.options.ble.sendCommand(dev.mac, dev.sku, cmd);
      if (ok) {
        this.applyOptimisticState(dev, cmd);
        return { ok: true, outcome: 'confirmed', transportUsed: 'ble', requiresInternet: false };
      }
      return { ok: false, outcome: 'failed', requiresInternet: false, error: 'govee_ble_failed' };
    }

    return {
      ok: false,
      outcome: 'failed',
      requiresInternet: route.requiresInternet,
      error: route.reason ?? 'no_available_transport',
    };
  }

  /** Migrates existing Govee2MQTT and Homebridge Govee devices into canonical IDs with rollback safety. */
  migrateLegacyDevices(
    legacyDevices: readonly GoveeLegacyMigrationItem[],
    options?: { readonly interruptAfter?: number },
  ): GoveeMigrationReport {
    return runSafeGoveeMigration({
      devices: this.devices,
      aliases: this.aliases,
      allowBle: this.allowBle,
      legacyDevices,
      interruptAfter: options?.interruptAfter,
      upsert: (input) => this.upsertDevice(input),
    });
  }

  /** Restores registry state to a previously captured migration checkpoint. */
  restoreMigrationCheckpoint(checkpoint: GoveeMigrationCheckpoint): void {
    this.devices.clear();
    for (const [k, v] of checkpoint.devices) this.devices.set(k, v);
    this.aliases.clear();
    for (const [k, v] of checkpoint.aliases) this.aliases.set(k, v);
  }

  /** Projects a GoveeDeviceRecord into HAUS's unified HausDevice model. */
  toHausDevice(record: GoveeDeviceRecord): HausDevice {
    return projectGoveeDeviceToHaus(record);
  }

  async stop(): Promise<void> {
    if (this.lanStarted && this.options.lan) {
      await this.options.lan.stop();
      this.lanStarted = false;
    }
  }

  private applyOptimisticState(dev: GoveeDeviceRecord, cmd: GoveeCommand): void {
    if (cmd.type === 'power')
      dev.state[cmd.channel && cmd.channel > 1 ? `on_${cmd.channel}` : 'on'] = cmd.on;
    if (cmd.type === 'brightness') dev.state.brightness = cmd.value;
    if (cmd.type === 'rgb') dev.state.rgb = [cmd.r, cmd.g, cmd.b];
    if (cmd.type === 'color_temp') dev.state.kelvin = cmd.kelvin;
    if (cmd.type === 'scene') dev.state.sceneId = cmd.sceneId;
    if (cmd.type === 'diy_scene') dev.state.diyId = cmd.diyId;
    if (cmd.type === 'music_mode') dev.state.musicMode = cmd.modeId;
    if (cmd.type === 'target_temp') dev.state.targetTemp = cmd.celsius;
  }
}
