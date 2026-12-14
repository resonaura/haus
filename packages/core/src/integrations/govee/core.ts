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
  readonly transportUsed?: GoveeTransportKind;
  readonly requiresInternet: boolean;
  readonly deduped?: boolean;
  readonly error?: string;
}

export interface GoveeMigrationReport {
  readonly migratedCount: number;
  readonly deduplicatedCount: number;
  readonly aliases: ReadonlyArray<{ readonly legacyId: string; readonly canonicalId: string }>;
  readonly preservedRooms: Readonly<Record<string, string>>;
}

export interface HausGoveeCoreOptions {
  readonly allowBle?: boolean;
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
  private apiKey?: string;
  private lanStarted = false;
  private cloudRequestsToday = 0;

  constructor(private readonly options: HausGoveeCoreOptions = {}) {
    this.allowBle = options.allowBle ?? true;
    this.apiKey = options.apiKey;
    this.cloudBaseUrl = (options.cloudBaseUrl ?? DEFAULT_CLOUD_BASE).replace(/\/+$/, '');
    this.dailyCloudQuota = options.dailyCloudQuota ?? 9500;
    this.minCloudCommandGapMs = options.minCloudCommandGapMs ?? 450;
    this.sleepFn = options.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  setApiKey(apiKey: string | undefined): void {
    this.apiKey = apiKey?.trim() || undefined;
  }

  isLanActive(): boolean {
    return this.lanStarted;
  }

  getCloudRequestCount(): number {
    return this.cloudRequestsToday;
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

  /** Lazily enumerates Govee OpenAPI v2 devices (rate-limited, never called without apiKey). */
  async syncCloudDevices(): Promise<readonly GoveeDeviceRecord[]> {
    if (!this.apiKey || !this.options.fetchFn) return [];
    if (this.cloudRequestsToday >= this.dailyCloudQuota) {
      throw new Error('govee_cloud_rate_limit');
    }
    this.cloudRequestsToday += 1;
    const res = await this.options.fetchFn(`${this.cloudBaseUrl}/router/api/v1/user/devices`, {
      method: 'GET',
      headers: { 'Govee-API-Key': this.apiKey, Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`govee_cloud_http_${res.status}`);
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

  /** Dispatches command via local-first LAN → Cloud OpenAPI v2 → optional BLE (never BLE on Nano). */
  async executeCommand(
    idOrAlias: string,
    cmd: GoveeCommand,
    nowMs = Date.now(),
  ): Promise<GoveeCommandResult> {
    const dev = this.getDevice(idOrAlias);
    if (!dev) return { ok: false, requiresInternet: false, error: 'device_not_found' };

    // Deduplicate identical burst commands within 150 ms to avoid duplicate LAN/Cloud traffic.
    const fp = JSON.stringify(cmd);
    const prevCmd = this.lastCmdFingerprint.get(dev.id);
    if (prevCmd && prevCmd.key === fp && nowMs - prevCmd.at < 150) {
      return { ok: true, requiresInternet: false, deduped: true };
    }
    this.lastCmdFingerprint.set(dev.id, { key: fp, at: nowMs });

    // 1. Prefer local LAN UDP when device has LAN IP and command has a LAN opcode.
    const lanPayload = buildGoveeLanPayload(cmd);
    if (dev.lanIp && dev.capabilities.supportsLan && lanPayload && this.options.lan) {
      if (!this.lanStarted) {
        await this.options.lan.start();
        this.lanStarted = true;
      }
      const sent = await this.options.lan.sendCommand(dev.lanIp, lanPayload);
      if (sent) {
        this.applyOptimisticState(dev, cmd);
        return { ok: true, transportUsed: 'lan', requiresInternet: false };
      }
    }

    // 2. Fall back to Official Govee OpenAPI v2 for cloud-only features (RGBIC segments, scenes, appliances).
    if (dev.capabilities.supportsCloud && this.apiKey && this.options.fetchFn) {
      if (this.cloudRequestsToday >= this.dailyCloudQuota) {
        return { ok: false, requiresInternet: true, error: 'govee_cloud_rate_limit' };
      }
      const prevCloudAt = this.lastCloudSendAt.get(dev.id);
      if (prevCloudAt !== undefined && this.minCloudCommandGapMs > 0) {
        const waitMs = this.minCloudCommandGapMs - (nowMs - prevCloudAt);
        if (waitMs > 0) await this.sleepFn(waitMs);
      }
      this.lastCloudSendAt.set(dev.id, Math.max(nowMs, Date.now()));
      this.cloudRequestsToday += 1;
      const cap = buildGoveeCloudCapability(cmd);
      const res = await this.options.fetchFn(`${this.cloudBaseUrl}/router/api/v1/device/control`, {
        method: 'POST',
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
      if (res.ok) {
        this.applyOptimisticState(dev, cmd);
        return { ok: true, transportUsed: 'cloud', requiresInternet: true };
      }
      return { ok: false, requiresInternet: true, error: `govee_cloud_http_${res.status}` };
    }

    // 3. Optional BLE fallback strictly gated by allowBle (disabled on Haus Nano).
    if (this.allowBle && dev.capabilities.supportsBle && this.options.ble) {
      const ok = await this.options.ble.sendCommand(dev.mac, dev.sku, cmd);
      if (ok) {
        this.applyOptimisticState(dev, cmd);
        return { ok: true, transportUsed: 'ble', requiresInternet: false };
      }
      return { ok: false, requiresInternet: false, error: 'govee_ble_failed' };
    }

    return {
      ok: false,
      requiresInternet: !lanPayload,
      error:
        dev.capabilities.bleOnly && !this.allowBle
          ? 'ble_unsupported_on_nano'
          : 'no_available_transport',
    };
  }

  /** Migrates existing Govee2MQTT and Homebridge Govee devices into canonical IDs with zero loss. */
  migrateLegacyDevices(legacyDevices: readonly HausDevice[]): GoveeMigrationReport {
    const aliases: Array<{ readonly legacyId: string; readonly canonicalId: string }> = [];
    const preservedRooms: Record<string, string> = {};
    let deduplicatedCount = 0;

    for (const legacy of legacyDevices) {
      const rawMac =
        normalizeGoveeMac(legacy.serialNumber) ??
        normalizeGoveeMac(legacy.source?.externalId) ??
        normalizeGoveeMac(legacy.id);
      if (!rawMac) continue;
      const cid = canonicalGoveeDeviceId(rawMac);
      if (this.devices.has(cid)) deduplicatedCount += 1;
      const isHb = legacy.source?.instanceId?.startsWith('homebridge:');
      const record = this.upsertDevice({
        rawId: rawMac,
        sku: legacy.model ?? 'H6006',
        name: legacy.name,
        lanIp: legacy.address,
        transport: isHb && this.allowBle ? 'ble' : legacy.address ? 'lan' : 'cloud',
        roomId: legacy.roomId,
        legacyId: legacy.id,
      });
      aliases.push({ legacyId: legacy.id, canonicalId: record.id });
      if (record.roomId) preservedRooms[record.id] = record.roomId;
    }

    return {
      migratedCount: aliases.length,
      deduplicatedCount,
      aliases,
      preservedRooms,
    };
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
