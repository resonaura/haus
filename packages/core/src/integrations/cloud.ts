/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Shared Wave 2G.3 cloud integration contracts: verification status, action outcomes,
 * route availability, market exclusions (separate from server region and UI language),
 * Retry-After / backoff / quota limiter, strict HTTPS check, echo fencing, and secret redaction.
 */

export type CloudVerificationStatus = 'SIMULATED' | 'LIVE_VERIFIED' | 'COMMERCIAL_AUTH_PENDING';

export type CloudActionOutcome =
  'queued' | 'sent' | 'accepted' | 'confirmed' | 'failed' | 'cancelled' | 'uncertain';

export type CloudRouteState =
  'local' | 'cloud' | 'helper_required' | 'unavailable' | 'reauth_required' | 'permission_denied';

export type CloudExecutionOwner = 'hub' | 'helper' | 'nano-lan';

/** Country-level market exclusions (independent of cloud server regions and UI languages). */
export const EXCLUDED_CLOUD_MARKETS: ReadonlySet<string> = new Set(['RU', 'KP']);

const EXCLUDED_ALPHA3: ReadonlySet<string> = new Set(['RUS', 'PRK']);

/**
 * Returns false only for explicitly excluded markets (RU/RUS/ru-RU, KP/PRK/ko-KP);
 * preserves all other countries and bare UI language codes (e.g., 'ru', 'ko').
 */
export function isCloudMarketAllowed(countryCode: string | undefined): boolean {
  if (!countryCode) return true;
  const norm = countryCode.trim().toUpperCase().replace(/_/g, '-');
  if (!norm) return true;
  if (EXCLUDED_CLOUD_MARKETS.has(norm) || EXCLUDED_ALPHA3.has(norm)) return false;
  const parts = norm.split('-');
  if (parts.length >= 2) {
    const regionPart = parts[parts.length - 1]!;
    if (EXCLUDED_CLOUD_MARKETS.has(regionPart) || EXCLUDED_ALPHA3.has(regionPart)) return false;
  }
  return true;
}

/** Validates HTTPS cloud endpoints; plain HTTP is permitted only when loopback simulation is explicitly enabled. */
export function assertSecureCloudEndpoint(
  rawUrl: string,
  options: { readonly allowLoopbackHttp?: boolean } = {},
): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (trimmed.includes('\\')) {
    throw new Error('insecure_cloud_endpoint:backslash_not_allowed');
  }
  const parsed = new URL(trimmed);
  if (parsed.username || parsed.password) {
    throw new Error('insecure_cloud_endpoint:userinfo_not_allowed');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('insecure_cloud_endpoint:query_or_hash_not_allowed');
  }
  const cleanPath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  if (parsed.protocol === 'https:') return `${parsed.origin}${cleanPath}`;
  if (parsed.protocol === 'http:' && options.allowLoopbackHttp) {
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]') {
      return `${parsed.origin}${cleanPath}`;
    }
  }
  throw new Error(`insecure_cloud_endpoint:${parsed.protocol}//${parsed.hostname}`);
}

const MAX_RETRY_AFTER_MS = 60 * 60_000;

/** Parses HTTP Retry-After header (delta-seconds or HTTP-date), bounded to [0, 1 hour]. */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed);
    if (!Number.isFinite(sec) || sec < 0) return undefined;
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(sec * 1000));
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, parsedDate - nowMs));
  }
  return undefined;
}

/** Capped exponential backoff with bounded deterministic jitter (0..25% of delay). */
export function computeBackoffMs(
  attempt: number,
  baseMs = 1000,
  maxMs = 60_000,
  jitterFactor = 0.15,
): number {
  const exp = Math.max(0, Math.min(20, Math.floor(attempt)));
  const raw = Math.min(maxMs, baseMs * 2 ** exp);
  const clampedJitter = Math.max(0, Math.min(0.25, jitterFactor));
  return Math.min(maxMs, Math.round(raw * (1 + clampedJitter)));
}

/** Per-provider / per-account quota and Retry-After cooldown tracker (never stalls unrelated providers). */
export class ProviderQuotaTracker {
  private cooldownUntilMs = 0;
  private consecutiveFailures = 0;
  private requestCount = 0;
  private rateLimitEvents = 0;
  private dayBucket = 0;

  constructor(
    private readonly dailyLimit: number,
    private readonly baseBackoffMs = 1000,
    private readonly maxBackoffMs = 60_000,
  ) {}

  private rollDay(nowMs: number): void {
    const bucket = Math.floor(nowMs / 86_400_000);
    if (bucket !== this.dayBucket) {
      this.dayBucket = bucket;
      this.requestCount = 0;
    }
  }

  canSend(nowMs = Date.now()): {
    readonly allowed: boolean;
    readonly retryAfterMs?: number;
    readonly reason?: string;
  } {
    this.rollDay(nowMs);
    if (this.cooldownUntilMs > nowMs) {
      return {
        allowed: false,
        retryAfterMs: this.cooldownUntilMs - nowMs,
        reason: 'cooldown_active',
      };
    }
    if (this.requestCount >= this.dailyLimit) {
      return { allowed: false, reason: 'daily_quota_exceeded' };
    }
    return { allowed: true };
  }

  recordAttempt(nowMs = Date.now()): void {
    this.rollDay(nowMs);
    this.requestCount += 1;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.cooldownUntilMs = 0;
  }

  recordRateLimit(retryAfterHeader: string | null | undefined, nowMs = Date.now()): number {
    this.rateLimitEvents += 1;
    this.consecutiveFailures += 1;
    const delay =
      parseRetryAfterMs(retryAfterHeader, nowMs) ??
      computeBackoffMs(this.consecutiveFailures - 1, this.baseBackoffMs, this.maxBackoffMs, 0.2);
    this.cooldownUntilMs = nowMs + delay;
    return delay;
  }

  recordTransientFailure(nowMs = Date.now()): number {
    this.consecutiveFailures += 1;
    const delay = computeBackoffMs(
      this.consecutiveFailures - 1,
      this.baseBackoffMs,
      this.maxBackoffMs,
      0.15,
    );
    this.cooldownUntilMs = nowMs + delay;
    return delay;
  }

  getStats(): {
    readonly requestsToday: number;
    readonly rateLimitEvents: number;
    readonly consecutiveFailures: number;
    readonly cooldownUntilMs: number;
  } {
    return {
      requestsToday: this.requestCount,
      rateLimitEvents: this.rateLimitEvents,
      consecutiveFailures: this.consecutiveFailures,
      cooldownUntilMs: this.cooldownUntilMs,
    };
  }
}

/**
 * Bounded echo / stale-report deduplicator preventing double-triggered automations
 * when LAN and cloud report the same state change or equal timestamps arrive out of order.
 */
export class EchoDeduplicator {
  private readonly latest = new Map<
    string,
    { valueKey: string; tsMs: number; seq: number; source: string }
  >();

  constructor(
    private readonly maxEntries = 256,
    private readonly echoWindowMs = 1500,
  ) {}

  /**
   * Returns true if this report should be applied; false if it is stale or an echo
   * of an already-applied transition within `echoWindowMs`.
   */
  accept(input: {
    readonly key: string;
    readonly value: unknown;
    readonly tsMs: number;
    readonly seq: number;
    readonly source: string;
  }): {
    readonly accept: boolean;
    readonly reason?: 'stale_timestamp' | 'stale_sequence' | 'echo_duplicate';
  } {
    const valueKey = JSON.stringify(input.value);
    const prev = this.latest.get(input.key);
    if (prev) {
      if (input.tsMs < prev.tsMs) {
        return { accept: false, reason: 'stale_timestamp' };
      }
      if (input.tsMs === prev.tsMs && input.seq < prev.seq) {
        return { accept: false, reason: 'stale_sequence' };
      }
      if (
        prev.valueKey === valueKey &&
        prev.source !== input.source &&
        Math.abs(input.tsMs - prev.tsMs) <= this.echoWindowMs
      ) {
        return { accept: false, reason: 'echo_duplicate' };
      }
    }
    if (!prev && this.latest.size >= this.maxEntries) {
      const oldestKey = this.latest.keys().next().value;
      if (oldestKey !== undefined) this.latest.delete(oldestKey);
    }
    this.latest.set(input.key, {
      valueKey,
      tsMs: input.tsMs,
      seq: input.seq,
      source: input.source,
    });
    return { accept: true };
  }
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /((?:["']?authorization["']?)\s*[:=]\s*["']?(?:bearer|basic)\s+)[^"',\r\n}]+/gi,
  /(bearer\s+|basic\s+)[^\s"',\r\n}]+/gi,
  /(["']?(?:access_?token|refresh_?token|api[-_]?key|govee-api-key|authorization|user_?code|client_?secret|local_?key|password|x-token|x-sign|x-appkey|encdata|qrcode|ssecurity|servicetoken|passtoken|set-cookie|cookie|psk)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,&"'}]+)/gi,
];

/** Redacts cloud credentials, tokens, user codes, auth headers, and API keys from logs/errors/UI diagnostics. */
export function redactCloudSecrets(input: string): string {
  let out = input;
  out = out.replace(SECRET_PATTERNS[0]!, '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[1]!, '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[2]!, (_m, prefix: string, val: string) => {
    if (val.startsWith('"') && val.endsWith('"')) return `${prefix}"[REDACTED]"`;
    if (val.startsWith("'") && val.endsWith("'")) return `${prefix}'[REDACTED]'`;
    return `${prefix}[REDACTED]`;
  });
  return out;
}

export interface CloudMatrixRow {
  readonly vendor: 'tuya' | 'xiaomi' | 'govee';
  readonly upstreamRef: string;
  readonly upstreamRev: string;
  readonly license: string;
  readonly hausSource: string;
  readonly capabilityScope: string;
  readonly routes: readonly ('lan' | 'cloud' | 'ble')[];
  readonly authKind: string;
  readonly regionModel: string;
  readonly executionOwner: CloudExecutionOwner;
  readonly nanoFitVerdict: string;
  readonly verificationStatus: readonly CloudVerificationStatus[];
}

/** Compact Wave 2G.3 cloud architecture and budget matrix (Nano stays LAN-only; cloud runs on Hub/helper). */
export const CLOUD_INTEGRATION_MATRIX: readonly CloudMatrixRow[] = [
  {
    vendor: 'tuya',
    upstreamRef: 'tuya/tuya-device-sharing-sdk + HA Core tuya',
    upstreamRev: '0.2.15 (170cfd9ee7ae) / HA 2024.12.5',
    license: 'MIT / Apache-2.0',
    hausSource:
      'apps/hub/src/commissioning/tuya/* + packages/core/src/integrations/tuya/engine.ts + packages/native/src/tuya/tuya.cpp',
    capabilityScope:
      'DP bool/int/enum/online/rights/power/light/climate/cover (no cloud-to-LAN key assumption)',
    routes: ['lan', 'cloud'],
    authKind: 'User Code + QR approval (token refresh single-flight)',
    regionModel: 'Endpoint returned by Tuya auth (HTTPS enforced)',
    executionOwner: 'hub',
    nanoFitVerdict:
      'LAN v3.3/3.4/3.5 on Nano (10 KiB Flash); Cloud QR/AES-GCM runs on Hub/helper (exceeds 25,388 B WROOM pre-cliff allowance)',
    verificationStatus: ['SIMULATED', 'COMMERCIAL_AUTH_PENDING'],
  },
  {
    vendor: 'xiaomi',
    upstreamRef: 'XiaoMi/ha_xiaomi_home (clean-room spec ref) + HA Core xiaomi_miio',
    upstreamRev: 'v0.5.0 (75b3acb6325a) / HA 2024.12.5',
    license: 'Clean-room GPL-3.0-or-later (zero copied ha_xiaomi_home code)',
    hausSource:
      'packages/core/src/integrations/xiaomi/{core,runtime}.ts + packages/native/include/haus/net/lan/crypto.hpp',
    capabilityScope: 'OAuth 2.0 + MIoT siid/piid properties/actions/events + local miIO UDP 54321',
    routes: ['lan', 'cloud'],
    authKind: 'OAuth 2.0 region-bound + single-flight rotating refresh token',
    regionModel: 'Server regions cn/de/i2/sg/us; market exclusions RU/KP (UI languages preserved)',
    executionOwner: 'hub',
    nanoFitVerdict: 'miIO LAN on Nano (7 KiB Flash); OAuth 2.0 + MIoT cloud runs on Hub/helper',
    verificationStatus: ['SIMULATED', 'COMMERCIAL_AUTH_PENDING'],
  },
  {
    vendor: 'govee',
    upstreamRef: 'wez/govee2mqtt + homebridge-plugins/homebridge-govee + Govee OpenAPI v2',
    upstreamRev: '2024.10.1 (6f5a8449ca63) / 11.39.1 (1fea70f62d2c)',
    license: 'MIT / MIT',
    hausSource:
      'packages/core/src/integrations/govee/* + apps/hub/src/integrations/govee* + packages/kitsune/src/homebridge/govee-catalog.ts',
    capabilityScope:
      'Unified catalog entry: local lighting (LAN UDP) + cloud RGBIC/scenes/appliances + optional BLE (non-Nano)',
    routes: ['lan', 'cloud', 'ble'],
    authKind: 'User-supplied Govee OpenAPI v2 API key (local LAN needs no key)',
    regionModel: 'Global OpenAPI v2 (https://openapi.api.govee.com)',
    executionOwner: 'hub',
    nanoFitVerdict:
      'Govee UDP LAN on Nano (8 KiB Flash); OpenAPI v2 cloud + full SKU catalog runs on Hub/helper (no BLE on Nano)',
    verificationStatus: ['SIMULATED', 'COMMERCIAL_AUTH_PENDING'],
  },
];
