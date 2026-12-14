/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Clean-room native HAUS Xiaomi Home OAuth 2.0 + MIoT Spec engine (Phase 76 §24).
 * Zero source code or OAuth client credentials are copied from XiaoMi/ha_xiaomi_home
 * (whose upstream LICENSE is non-commercial Home-Assistant-only).
 * Production activation requires HAUS-owned Xiaomi Cloud OAuth 2.0 authorization.
 */

import type { DeviceCategory } from '../../device/category.js';
import type { HausDevice } from '../../device/types.js';
import type { Capability } from '../../types.js';

export type XiaomiCloudRegion = 'cn' | 'de' | 'i2' | 'sg' | 'us';

export const XIAOMI_REGIONAL_ENDPOINTS: Readonly<Record<XiaomiCloudRegion, string>> = {
  cn: 'https://ha.api.io.mi.com',
  de: 'https://de.ha.api.io.mi.com',
  i2: 'https://i2.ha.api.io.mi.com',
  sg: 'https://sg.ha.api.io.mi.com',
  us: 'https://us.ha.api.io.mi.com',
};

export interface XiaomiOAuthTokens {
  readonly region: XiaomiCloudRegion;
  readonly uid: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAtMs: number;
  readonly issuedAtMs: number;
  readonly tokenRevision: number;
}

export type XiaomiAuthStatus =
  | 'authenticated'
  | 'refreshing'
  | 'transient_backoff'
  | 'reauth_required'
  | 'authorization_required'
  | 'logged_out';

export interface XiaomiCredentialStore {
  load(entryId: string): Promise<XiaomiOAuthTokens | undefined>;
  saveAtomic(entryId: string, tokens: XiaomiOAuthTokens): Promise<void>;
  delete(entryId: string): Promise<void>;
}

export interface XiaomiOAuthTransport {
  refreshToken(params: {
    readonly clientId: string;
    readonly region: XiaomiCloudRegion;
    readonly refreshToken: string;
  }): Promise<
    | {
        readonly ok: true;
        readonly accessToken: string;
        readonly refreshToken?: string;
        readonly expiresInSec: number;
        readonly serverTimeMs?: number;
      }
    | {
        readonly ok: false;
        readonly permanentRevocation: boolean;
        readonly errorCode: string;
      }
  >;
  revokeToken?(params: {
    readonly clientId: string;
    readonly region: XiaomiCloudRegion;
    readonly accessToken: string;
  }): Promise<void>;
}

export interface XiaomiAuthManagerOptions {
  readonly entryId: string;
  readonly clientId?: string;
  readonly store: XiaomiCredentialStore;
  readonly transport: XiaomiOAuthTransport;
  readonly nowMs?: () => number;
  readonly proactiveRefreshWindowMs?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
}

/**
 * Resilient Xiaomi Home OAuth 2.0 session manager:
 * - Proactive refresh before expiry
 * - Single-flight Promise lock preventing concurrent refresh races
 * - Atomic credential persistence with refresh-token rotation
 * - Server-clock skew tolerance
 * - Exponential backoff on transient failures, immediate stop on permanent revocation
 */
export class XiaomiAuthManager {
  private tokens?: XiaomiOAuthTokens;
  private status: XiaomiAuthStatus = 'logged_out';
  private refreshInFlight?: Promise<XiaomiOAuthTokens>;
  private consecutiveFailures = 0;
  private nextRetryAtMs = 0;
  private clockSkewMs = 0;
  private lastError?: string;
  private readonly nowMs: () => number;
  private readonly proactiveWindowMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  constructor(private readonly options: XiaomiAuthManagerOptions) {
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.proactiveWindowMs = options.proactiveRefreshWindowMs ?? 5 * 60_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 2_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
    if (!options.clientId?.trim()) {
      this.status = 'authorization_required';
    }
  }

  getState(): {
    readonly status: XiaomiAuthStatus;
    readonly region?: XiaomiCloudRegion;
    readonly uid?: string;
    readonly consecutiveFailures: number;
    readonly nextRetryAtMs: number;
    readonly clockSkewMs: number;
    readonly lastError?: string;
  } {
    return {
      status: this.status,
      region: this.tokens?.region,
      uid: this.tokens?.uid,
      consecutiveFailures: this.consecutiveFailures,
      nextRetryAtMs: this.nextRetryAtMs,
      clockSkewMs: this.clockSkewMs,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  /** Restores persisted OAuth tokens across hub reboot or firmware upgrade without requiring re-login. */
  async restore(): Promise<boolean> {
    if (!this.options.clientId?.trim()) {
      this.status = 'authorization_required';
      return false;
    }
    const stored = await this.options.store.load(this.options.entryId);
    if (!stored || !stored.refreshToken) {
      this.status = 'logged_out';
      return false;
    }
    this.tokens = stored;
    this.status = 'authenticated';
    this.consecutiveFailures = 0;
    this.nextRetryAtMs = 0;
    return true;
  }

  async commitInitialTokens(tokens: XiaomiOAuthTokens): Promise<void> {
    await this.options.store.saveAtomic(this.options.entryId, tokens);
    this.tokens = tokens;
    this.status = 'authenticated';
    this.consecutiveFailures = 0;
    this.nextRetryAtMs = 0;
    this.lastError = undefined;
  }

  /** Returns a valid access token, coalescing concurrent callers into one single-flight refresh. */
  async getValidAccessToken(forceRefresh = false): Promise<string> {
    if (!this.options.clientId?.trim()) {
      this.status = 'authorization_required';
      throw new Error('xiaomi_oauth_authorization_required');
    }
    if (this.status === 'reauth_required') {
      throw new Error('xiaomi_reauth_required');
    }
    if (!this.tokens) {
      const restored = await this.restore();
      if (!restored || !this.tokens) throw new Error('xiaomi_not_authenticated');
    }
    const adjustedNow = this.nowMs() + this.clockSkewMs;
    if (!forceRefresh && this.tokens.expiresAtMs - this.proactiveWindowMs > adjustedNow) {
      return this.tokens.accessToken;
    }
    const refreshed = await this.refreshSingleFlight();
    return refreshed.accessToken;
  }

  private refreshSingleFlight(): Promise<XiaomiOAuthTokens> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const now = this.nowMs();
    if (this.nextRetryAtMs > now) {
      return Promise.reject(new Error('xiaomi_refresh_backoff_active'));
    }
    const current = this.tokens;
    if (!current) return Promise.reject(new Error('xiaomi_not_authenticated'));
    const clientId = this.options.clientId!;

    this.status = 'refreshing';
    const promise = (async () => {
      try {
        const res = await this.options.transport.refreshToken({
          clientId,
          region: current.region,
          refreshToken: current.refreshToken,
        });
        if (!res.ok) {
          this.lastError = res.errorCode;
          if (res.permanentRevocation) {
            this.status = 'reauth_required';
            this.consecutiveFailures = 0;
            this.nextRetryAtMs = 0;
            throw new Error(`xiaomi_reauth_required:${res.errorCode}`);
          }
          this.consecutiveFailures += 1;
          const delay = Math.min(
            this.maxBackoffMs,
            this.baseBackoffMs * 2 ** (this.consecutiveFailures - 1),
          );
          this.nextRetryAtMs = this.nowMs() + delay;
          this.status = 'transient_backoff';
          throw new Error(`xiaomi_refresh_transient:${res.errorCode}`);
        }

        const localNow = this.nowMs();
        if (typeof res.serverTimeMs === 'number' && Number.isFinite(res.serverTimeMs)) {
          this.clockSkewMs = res.serverTimeMs - localNow;
        }
        const effectiveNow = localNow + this.clockSkewMs;
        const nextTokens: XiaomiOAuthTokens = {
          region: current.region,
          uid: current.uid,
          accessToken: res.accessToken,
          refreshToken: res.refreshToken || current.refreshToken,
          issuedAtMs: effectiveNow,
          expiresAtMs: effectiveNow + Math.max(60, res.expiresInSec) * 1000,
          tokenRevision: current.tokenRevision + 1,
        };
        await this.options.store.saveAtomic(this.options.entryId, nextTokens);
        this.tokens = nextTokens;
        this.status = 'authenticated';
        this.consecutiveFailures = 0;
        this.nextRetryAtMs = 0;
        this.lastError = undefined;
        return nextTokens;
      } finally {
        this.refreshInFlight = undefined;
      }
    })();

    this.refreshInFlight = promise;
    return promise;
  }

  /**
   * Called when internet connectivity is restored after an outage: clears transient backoff and
   * validates or refreshes the session via single-flight without forcing user re-login.
   */
  async recoverFromNetworkOutage(): Promise<XiaomiAuthStatus> {
    if (this.status === 'reauth_required' || this.status === 'authorization_required') {
      return this.status;
    }
    this.nextRetryAtMs = 0;
    this.consecutiveFailures = 0;
    if (!this.tokens) {
      const ok = await this.restore();
      if (!ok) return this.status;
    }
    try {
      await this.getValidAccessToken(false);
    } catch {
      // Status already transitioned cleanly to transient_backoff or reauth_required.
    }
    return this.status;
  }

  async logout(): Promise<void> {
    const current = this.tokens;
    if (current && this.options.clientId && this.options.transport.revokeToken) {
      await this.options.transport
        .revokeToken({
          clientId: this.options.clientId,
          region: current.region,
          accessToken: current.accessToken,
        })
        .catch(() => undefined);
    }
    this.tokens = undefined;
    this.refreshInFlight = undefined;
    this.status = 'logged_out';
    this.consecutiveFailures = 0;
    this.nextRetryAtMs = 0;
    await this.options.store.delete(this.options.entryId);
  }
}

export interface MiotPropertySpec {
  readonly siid: number;
  readonly piid: number;
  readonly name: string;
  readonly access: readonly ('read' | 'write' | 'notify')[];
  readonly format: 'bool' | 'uint8' | 'uint16' | 'uint32' | 'int32' | 'float' | 'string';
  readonly unit?: string;
}

export interface MiotDeviceDescriptor {
  readonly did: string;
  readonly model: string;
  readonly name: string;
  readonly urn: string;
  readonly homeId?: string;
  readonly roomName?: string;
  readonly lanIp?: string;
  readonly online: boolean;
  readonly properties: readonly MiotPropertySpec[];
}

export function inferMiotCategory(urn: string): DeviceCategory {
  const lower = urn.toLowerCase();
  if (lower.includes(':light:')) return 'lighting';
  if (lower.includes(':outlet:') || lower.includes(':plug:') || lower.includes(':switch:'))
    return 'power';
  if (
    lower.includes(':air-conditioner:') ||
    lower.includes(':heater:') ||
    lower.includes(':fan:') ||
    lower.includes(':humidifier:') ||
    lower.includes(':air-purifier:')
  )
    return 'climate';
  if (lower.includes(':curtain:')) return 'covers';
  if (lower.includes(':lock:')) return 'security';
  if (lower.includes(':motion-sensor:')) return 'occupancy_sensors';
  if (lower.includes(':temperature') || lower.includes(':humidity')) return 'environmental_sensors';
  return 'appliances';
}

/** Projects a MIoT spec device into HAUS's unified HausDevice model. */
export function mapMiotDeviceToHaus(
  dev: MiotDeviceDescriptor,
  values: Readonly<Record<string, unknown>> = {},
): HausDevice {
  const capabilities: Capability[] = [];
  const readings: Record<string, { readonly value: unknown; readonly freshness: 'live' }> = {};
  for (const prop of dev.properties) {
    const key = `${prop.siid}.${prop.piid}`;
    const readable = prop.access.includes('read');
    const writable = prop.access.includes('write');
    if (prop.name === 'on') {
      capabilities.push({
        id: 'on_off',
        kind: 'on_off',
        readable,
        operations: writable ? ['turn_on', 'turn_off'] : [],
      });
      if (values[key] !== undefined)
        readings.on_off = { value: Boolean(values[key]), freshness: 'live' };
    } else if (prop.name === 'brightness') {
      capabilities.push({
        id: 'brightness',
        kind: 'brightness',
        readable,
        operations: writable ? ['set_brightness'] : [],
        minimum: 1,
        maximum: 100,
      });
      if (values[key] !== undefined)
        readings.brightness = { value: Number(values[key]), freshness: 'live' };
    } else if (prop.name === 'temperature') {
      capabilities.push({
        id: 'temperature',
        kind: 'numeric',
        readable,
        operations: [],
        unit: '°C',
      });
      if (values[key] !== undefined)
        readings.temperature = { value: Number(values[key]), freshness: 'live' };
    } else if (prop.name === 'relative-humidity') {
      capabilities.push({ id: 'humidity', kind: 'numeric', readable, operations: [], unit: '%' });
      if (values[key] !== undefined)
        readings.humidity = { value: Number(values[key]), freshness: 'live' };
    } else if (prop.name === 'target-temperature') {
      capabilities.push({
        id: 'target_temperature',
        kind: 'numeric',
        readable,
        operations: writable ? ['set'] : [],
        unit: '°C',
      });
      if (values[key] !== undefined)
        readings.target_temperature = { value: Number(values[key]), freshness: 'live' };
    }
  }
  const canonicalId = `xiaomi:${dev.did}`;
  return {
    id: canonicalId,
    stableKey: canonicalId,
    name: dev.name,
    manufacturer: 'Xiaomi',
    model: dev.model,
    serialNumber: dev.did,
    category: inferMiotCategory(dev.urn),
    ...(dev.lanIp ? { address: dev.lanIp } : {}),
    source: { instanceId: 'xiaomi_home', externalId: dev.did },
    sourceRefs: [{ instanceId: 'xiaomi_home', externalId: dev.did, protocol: 'vendor' }],
    connectivity: {
      protocol: dev.lanIp ? 'local_ip' : 'virtual',
      ...(dev.lanIp ? { address: dev.lanIp } : {}),
    },
    availability: dev.online ? 'online' : 'offline',
    endpoints: [
      {
        id: `${canonicalId}:main`,
        name: dev.name,
        capabilities,
        readings: readings as Record<
          string,
          { readonly value: string | number | boolean | null; readonly freshness: 'live' }
        >,
      },
    ],
  };
}

/** Migrates legacy xiaomi_miot devices to canonical xiaomi:<did> IDs preserving rooms & aliases. */
export function migrateLegacyXiaomiMiotDevices(legacyDevices: readonly HausDevice[]): {
  readonly aliases: ReadonlyArray<{ readonly legacyId: string; readonly canonicalId: string }>;
  readonly preservedRooms: Readonly<Record<string, string>>;
  readonly requiresInitialOAuth: true;
} {
  const aliases: Array<{ readonly legacyId: string; readonly canonicalId: string }> = [];
  const preservedRooms: Record<string, string> = {};
  for (const dev of legacyDevices) {
    const did = (dev.serialNumber || dev.source?.externalId || '')
      .replace(/^xiaomi[_:]?/i, '')
      .trim();
    if (!did) continue;
    const canonicalId = `xiaomi:${did}`;
    aliases.push({ legacyId: dev.id, canonicalId });
    if (dev.roomId) preservedRooms[canonicalId] = dev.roomId;
  }
  return { aliases, preservedRooms, requiresInitialOAuth: true };
}
