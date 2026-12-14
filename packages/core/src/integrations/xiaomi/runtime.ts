/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Development vs Production Xiaomi Home authorization provider abstraction,
 * MIoT MQTT event parser, and local-first MIoT device controller.
 */

import type { XiaomiCloudRegion } from './core.js';

export type XiaomiAuthMode = 'development' | 'production';

export interface XiaomiAuthProviderPolicy {
  readonly authorized: boolean;
  readonly mode: XiaomiAuthMode;
  readonly providerKind: 'haus_production' | 'ha_xiaomi_home_development' | 'unconfigured';
  readonly status: 'AUTHORIZED' | 'DEV_AUTHORIZED' | 'AUTHORIZATION_REQUIRED';
  readonly commercialReleaseBlocker: boolean;
  readonly clientId?: string;
  readonly region: XiaomiCloudRegion;
  readonly warning?: string;
}

/**
 * Separates local development authorization (via existing Home Assistant Xiaomi Home session)
 * from commercial production authorization (requiring a HAUS-owned Xiaomi OAuth 2.0 Client ID).
 * Protocol logic, MIoT spec mapping, and MQTT/local transports remain 100% identical across modes.
 */
export function resolveXiaomiAuthProvider(env: {
  readonly mode?: XiaomiAuthMode;
  readonly region?: XiaomiCloudRegion;
  readonly hausClientId?: string;
  readonly devHaSessionReady?: boolean;
}): XiaomiAuthProviderPolicy {
  const mode: XiaomiAuthMode = env.mode ?? 'production';
  const region: XiaomiCloudRegion = env.region ?? 'de';
  const hausId = env.hausClientId?.trim();
  if (hausId) {
    return {
      authorized: true,
      mode,
      providerKind: 'haus_production',
      status: 'AUTHORIZED',
      commercialReleaseBlocker: false,
      clientId: hausId,
      region,
    };
  }
  if (mode === 'development' && env.devHaSessionReady) {
    return {
      authorized: true,
      mode: 'development',
      providerKind: 'ha_xiaomi_home_development',
      status: 'DEV_AUTHORIZED',
      commercialReleaseBlocker: true,
      region,
      warning:
        'Using local Home Assistant Xiaomi Home development bridge. Commercial release still requires HAUS-owned Xiaomi OAuth 2.0 registration.',
    };
  }
  return {
    authorized: false,
    mode,
    providerKind: 'unconfigured',
    status: 'AUTHORIZATION_REQUIRED',
    commercialReleaseBlocker: true,
    region,
    warning:
      'Production Xiaomi Cloud OAuth 2.0 requires HAUS-owned app registration. Local development bridge and local MIoT transports remain available.',
  };
}

export interface XiaomiMiotPropertyChange {
  readonly did: string;
  readonly siid: number;
  readonly piid: number;
  readonly value: unknown;
}

/** Parses MIoT cloud/local MQTT `properties-changed` payloads safely with strict bounds. */
export function parseXiaomiMiotMqttEvent(payload: unknown): readonly XiaomiMiotPropertyChange[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const rec = payload as Record<string, unknown>;
  if (rec.method !== 'properties_changed' && rec.method !== 'properties-changed') return [];
  const params = Array.isArray(rec.params) ? rec.params : [];
  const out: XiaomiMiotPropertyChange[] = [];
  for (const entry of params.slice(0, 64)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    if (
      typeof item.did === 'string' &&
      typeof item.siid === 'number' &&
      typeof item.piid === 'number'
    ) {
      out.push({ did: item.did, siid: item.siid, piid: item.piid, value: item.value });
    }
  }
  return out;
}

export interface XiaomiLocalMiotPort {
  setProperty(
    ip: string,
    did: string,
    siid: number,
    piid: number,
    value: unknown,
  ): Promise<boolean>;
  getProperty(ip: string, did: string, siid: number, piid: number): Promise<unknown>;
}

export interface XiaomiCloudMiotPort {
  setProperty(did: string, siid: number, piid: number, value: unknown): Promise<boolean>;
}

/** Local-first MIoT property controller falling back to authenticated Xiaomi Cloud API. */
export async function executeXiaomiMiotWrite(
  target: { readonly did: string; readonly lanIp?: string },
  prop: { readonly siid: number; readonly piid: number; readonly value: unknown },
  ports: { readonly local?: XiaomiLocalMiotPort; readonly cloud?: XiaomiCloudMiotPort },
): Promise<{ readonly ok: boolean; readonly transport?: 'local' | 'cloud' }> {
  if (target.lanIp && ports.local) {
    const ok = await ports.local
      .setProperty(target.lanIp, target.did, prop.siid, prop.piid, prop.value)
      .catch(() => false);
    if (ok) return { ok: true, transport: 'local' };
  }
  if (ports.cloud) {
    const ok = await ports.cloud
      .setProperty(target.did, prop.siid, prop.piid, prop.value)
      .catch(() => false);
    if (ok) return { ok: true, transport: 'cloud' };
  }
  return { ok: false };
}
