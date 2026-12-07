/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  authorizeMediaAction,
  type MediaActorContext,
  type MediaNetworkTrustPolicy,
  type PhysicalMediaDevice,
} from '@haus/core/media';
import { AirPlay2InteractivePairingSession, type AirPlayHapPairingCredentials } from '@haus/media';

const MAX_ACTIVE_PAIRING_SESSIONS = 8;
const PAIRING_SESSION_TTL_MS = 180_000;

interface ActivePairingEntry {
  readonly sessionId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly host: string;
  readonly port: number;
  readonly expiresAt: number;
  readonly session: AirPlay2InteractivePairingSession;
}

export interface StartedAirPlayPairingInfo {
  readonly sessionId: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly host: string;
  readonly port: number;
  readonly expiresAt: number;
}

export interface ConfirmedAirPlayPairingInfo {
  readonly paired: true;
  readonly deviceId: string;
  readonly host: string;
  readonly port: number;
}

function isValidCredentialsRecord(v: unknown): v is AirPlayHapPairingCredentials {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.clientId === 'string' &&
    typeof r.clientPrivateKeyPem === 'string' &&
    typeof r.serverId === 'string' &&
    typeof r.serverPublicKeyHex === 'string' &&
    typeof r.host === 'string' &&
    typeof r.port === 'number' &&
    Number.isFinite(r.port)
  );
}

/**
 * Owns persistent AirPlay 2 / Apple TV HAP Ed25519 pairing credentials and active interactive
 * on-screen 4-digit PIN pairing sessions on the Hub.
 * Security: private keys stay strictly on the Hub (`0o600` file) and are NEVER returned to clients.
 */
export class HubAirPlayPairingManager {
  private readonly byDeviceId = new Map<string, AirPlayHapPairingCredentials>();
  private readonly byEndpoint = new Map<string, AirPlayHapPairingCredentials>();
  private readonly activeSessions = new Map<string, ActivePairingEntry>();
  private readonly filePath?: string;

  constructor(options?: { readonly persistPath?: string }) {
    const isTest = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    if (options?.persistPath) {
      this.filePath = options.persistPath;
    } else if (!isTest) {
      const dir = process.env.HAUS_DATA_DIR || join(homedir() || tmpdir(), '.haus', 'media');
      this.filePath = join(dir, 'airplay-pairings.json');
    }
    this.loadFromDisk();
  }

  private endpointKey(host: string, port: number): string {
    return `${host.trim().toLowerCase()}:${port}`;
  }

  private loadFromDisk(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      if (typeof raw !== 'object' || raw === null) return;
      const doc = raw as {
        byDeviceId?: Record<string, unknown>;
        byEndpoint?: Record<string, unknown>;
      };
      for (const [k, v] of Object.entries(doc.byDeviceId ?? {})) {
        if (isValidCredentialsRecord(v)) this.byDeviceId.set(k, v);
      }
      for (const [k, v] of Object.entries(doc.byEndpoint ?? {})) {
        if (isValidCredentialsRecord(v)) this.byEndpoint.set(k, v);
      }
    } catch {
      // Corrupt or unreadable file — start clean without crashing Hub boot
    }
  }

  private saveToDisk(): void {
    if (!this.filePath) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
      const payload = JSON.stringify(
        {
          byDeviceId: Object.fromEntries(this.byDeviceId.entries()),
          byEndpoint: Object.fromEntries(this.byEndpoint.entries()),
        },
        null,
        2,
      );
      writeFileSync(this.filePath, payload, { mode: 0o600 });
      chmodSync(this.filePath, 0o600);
    } catch {
      // Best-effort persistence on read-only FS
    }
  }

  findCredentials(
    deviceId: string,
    host: string,
    port: number,
  ): AirPlayHapPairingCredentials | undefined {
    return this.byDeviceId.get(deviceId) ?? this.byEndpoint.get(this.endpointKey(host, port));
  }

  storeCredentials(deviceId: string, creds: AirPlayHapPairingCredentials): void {
    this.byDeviceId.set(deviceId, creds);
    this.byEndpoint.set(this.endpointKey(creds.host, creds.port), creds);
    this.saveToDisk();
  }

  private async reapExpired(): Promise<void> {
    const now = Date.now();
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.expiresAt <= now) {
        this.activeSessions.delete(id);
        await entry.session.cancel().catch(() => undefined);
      }
    }
  }

  resolveTargetEndpoint(input: {
    readonly devices: readonly PhysicalMediaDevice[];
    readonly deviceId?: string;
    readonly host?: string;
    readonly port?: number;
  }): {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly host: string;
    readonly port: number;
  } {
    const dev = input.deviceId
      ? input.devices.find(
          (d) =>
            d.id === input.deviceId ||
            d.entityIds.includes(input.deviceId!) ||
            d.haDeviceId === input.deviceId ||
            (input.deviceId!.startsWith('device:') &&
              d.haDeviceId === input.deviceId!.slice('device:'.length)),
        )
      : input.host
        ? input.devices.find((d) =>
            d.endpoints.some(
              (e) =>
                (e.protocol === 'airplay2' || e.protocol === 'airplay1') &&
                e.addresses.includes(input.host!),
            ),
          )
        : undefined;

    const apEp = dev?.endpoints.find((e) => e.protocol === 'airplay2' || e.protocol === 'airplay1');
    const host = apEp?.addresses[0] ?? input.host?.trim();
    const port =
      apEp?.port && apEp.port > 0 ? apEp.port : input.port && input.port > 0 ? input.port : 7000;
    if (!host) throw new Error('airplay_pairing_target_not_found');

    return {
      deviceId: dev?.id ?? input.deviceId ?? `airplay:${host}:${port}`,
      deviceName: dev?.name ?? apEp?.displayName ?? host,
      host,
      port,
    };
  }

  async startPairing(input: {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly host: string;
    readonly port: number;
    readonly trustPolicy?: MediaNetworkTrustPolicy;
  }): Promise<StartedAirPlayPairingInfo> {
    await this.reapExpired();
    const epKey = this.endpointKey(input.host, input.port);
    for (const [id, existing] of this.activeSessions.entries()) {
      if (
        this.endpointKey(existing.host, existing.port) === epKey ||
        existing.deviceId === input.deviceId
      ) {
        this.activeSessions.delete(id);
        await existing.session.cancel().catch(() => undefined);
      }
    }
    if (this.activeSessions.size >= MAX_ACTIVE_PAIRING_SESSIONS) {
      const oldest = this.activeSessions.keys().next().value;
      if (oldest) {
        const old = this.activeSessions.get(oldest);
        this.activeSessions.delete(oldest);
        await old?.session.cancel().catch(() => undefined);
      }
    }

    const session = new AirPlay2InteractivePairingSession(
      input.host,
      input.port,
      'Haus',
      input.trustPolicy,
    );
    await session.start();
    const sessionId = randomUUID();
    const expiresAt = Date.now() + PAIRING_SESSION_TTL_MS;
    this.activeSessions.set(sessionId, {
      sessionId,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      host: input.host,
      port: input.port,
      expiresAt,
      session,
    });
    return {
      sessionId,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      host: input.host,
      port: input.port,
      expiresAt,
    };
  }

  async confirmPairing(sessionId: string, pin: string): Promise<ConfirmedAirPlayPairingInfo> {
    await this.reapExpired();
    const entry = this.activeSessions.get(sessionId);
    if (!entry) throw new Error('airplay_pairing_session_expired');
    this.activeSessions.delete(sessionId);
    const creds = await entry.session.finish(pin);
    this.storeCredentials(entry.deviceId, creds);
    return {
      paired: true,
      deviceId: entry.deviceId,
      host: entry.host,
      port: entry.port,
    };
  }

  async cancelPairing(sessionId: string): Promise<{ readonly cancelled: boolean }> {
    const entry = this.activeSessions.get(sessionId);
    if (!entry) return { cancelled: false };
    this.activeSessions.delete(sessionId);
    await entry.session.cancel().catch(() => undefined);
    return { cancelled: true };
  }

  async authorizeAndStartPairing(input: {
    readonly actor: MediaActorContext;
    readonly authoritativeHomeId: string;
    readonly devices: readonly PhysicalMediaDevice[];
    readonly deviceId?: string;
    readonly host?: string;
    readonly port?: number;
  }): Promise<StartedAirPlayPairingInfo> {
    const resolved = this.resolveTargetEndpoint(input);
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.authoritativeHomeId,
      targetDeviceId: resolved.deviceId,
      targetScope: 'home-existing',
      requiredPermission: 'media:play',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_airplay_pairing');
    return this.startPairing(resolved);
  }

  async authorizeAndConfirmPairing(input: {
    readonly actor: MediaActorContext;
    readonly authoritativeHomeId: string;
    readonly sessionId: string;
    readonly pin: string;
  }): Promise<ConfirmedAirPlayPairingInfo> {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.authoritativeHomeId,
      targetDeviceId: input.sessionId,
      targetScope: 'home-existing',
      requiredPermission: 'media:play',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_airplay_pairing');
    return this.confirmPairing(input.sessionId, input.pin);
  }

  async authorizeAndCancelPairing(input: {
    readonly actor: MediaActorContext;
    readonly authoritativeHomeId: string;
    readonly sessionId: string;
  }): Promise<{ readonly cancelled: boolean }> {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.authoritativeHomeId,
      targetDeviceId: input.sessionId,
      targetScope: 'home-existing',
      requiredPermission: 'media:play',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_airplay_pairing');
    return this.cancelPairing(input.sessionId);
  }

  async destroy(): Promise<void> {
    const all = [...this.activeSessions.values()];
    this.activeSessions.clear();
    await Promise.all(all.map((e) => e.session.cancel().catch(() => undefined)));
  }
}
