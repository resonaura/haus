/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Xiaomi Home OAuth 2.0 flow state binding, market exclusion guard (RU/KP separate from
 * server region and UI language), wrong-region detection, and multi-account isolation.
 */

import { isCloudMarketAllowed } from '../cloud.js';
import type { XiaomiCloudRegion } from './core.js';

export const XIAOMI_CLOUD_REGIONS: readonly XiaomiCloudRegion[] = ['cn', 'de', 'i2', 'sg', 'us'];

/** Checks country-level market eligibility (blocks RU/KP without touching UI languages or server regions). */
export function isXiaomiMarketAllowed(countryCode: string | undefined): boolean {
  return isCloudMarketAllowed(countryCode);
}

/** Canonical isolation key separating multiple Xiaomi accounts and server regions. */
export function xiaomiAccountKey(region: XiaomiCloudRegion, uid: string): string {
  return `${region}:${uid.trim()}`;
}

/** Rejects cross-region mismatches where an account or response belongs to a different Xiaomi server region. */
export function assertXiaomiAccountRegionMatch(
  expected: XiaomiCloudRegion,
  actual: XiaomiCloudRegion | undefined,
): void {
  if (actual && actual !== expected) {
    throw new Error(`xiaomi_region_mismatch:expected=${expected}:actual=${actual}`);
  }
}

export interface XiaomiHomeSummary {
  readonly id: string;
  readonly name: string;
  readonly region: XiaomiCloudRegion;
}

/** Selects homes bound strictly to the authenticated server region and optional user filter. */
export function selectXiaomiHomes(
  homes: readonly XiaomiHomeSummary[],
  region: XiaomiCloudRegion,
  selectedHomeIds?: readonly string[],
): readonly XiaomiHomeSummary[] {
  const filter =
    selectedHomeIds && selectedHomeIds.length > 0 ? new Set(selectedHomeIds) : undefined;
  return homes.filter((h) => h.region === region && (!filter || filter.has(h.id)));
}

export interface XiaomiOAuthFlowSession {
  readonly flowId: string;
  readonly state: string;
  readonly userId: string;
  readonly region: XiaomiCloudRegion;
  readonly countryCode?: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  cancelled: boolean;
  consumed: boolean;
}

function safeStringEqual(a: string, b: string): boolean {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function createXiaomiOAuthFlow(params: {
  readonly flowId: string;
  readonly state: string;
  readonly userId: string;
  readonly region: XiaomiCloudRegion;
  readonly countryCode?: string;
  readonly nowMs?: number;
  readonly ttlMs?: number;
}): XiaomiOAuthFlowSession {
  if (!isXiaomiMarketAllowed(params.countryCode)) {
    throw new Error(`xiaomi_market_excluded:${params.countryCode}`);
  }
  if (!XIAOMI_CLOUD_REGIONS.includes(params.region)) {
    throw new Error(`xiaomi_invalid_region:${params.region}`);
  }
  if (!params.state.trim() || !params.userId.trim()) {
    throw new Error('xiaomi_oauth_invalid_binding');
  }
  const ttlMs = params.ttlMs ?? 5 * 60_000;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error('xiaomi_oauth_invalid_ttl');
  }
  const now = params.nowMs ?? Date.now();
  return {
    flowId: params.flowId,
    state: params.state,
    userId: params.userId,
    region: params.region,
    ...(params.countryCode ? { countryCode: params.countryCode.trim().toUpperCase() } : {}),
    createdAtMs: now,
    expiresAtMs: now + ttlMs,
    cancelled: false,
    consumed: false,
  };
}

export function validateXiaomiOAuthCallback(
  session: XiaomiOAuthFlowSession,
  callback: {
    readonly state: string;
    readonly userId: string;
    readonly region?: XiaomiCloudRegion;
    readonly countryCode?: string;
    readonly nowMs?: number;
  },
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (session.cancelled) return { ok: false, reason: 'flow_cancelled' };
  if (session.consumed) return { ok: false, reason: 'callback_replayed' };
  const now = callback.nowMs ?? Date.now();
  if (now < session.createdAtMs || now > session.expiresAtMs)
    return { ok: false, reason: 'flow_expired' };
  if (callback.userId !== session.userId) return { ok: false, reason: 'user_mismatch' };
  if (!safeStringEqual(callback.state, session.state))
    return { ok: false, reason: 'state_mismatch' };
  if (callback.region && callback.region !== session.region) {
    return { ok: false, reason: 'region_mismatch' };
  }
  if (!isXiaomiMarketAllowed(callback.countryCode)) {
    return { ok: false, reason: 'market_excluded' };
  }
  session.consumed = true;
  return { ok: true };
}

export function cancelXiaomiOAuthFlow(session: XiaomiOAuthFlowSession): void {
  session.cancelled = true;
}
