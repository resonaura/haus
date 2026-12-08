/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { dirname, join } from 'node:path';
import { TLSSocket } from 'node:tls';
import type { FastifyReply } from 'fastify';
import type { ClientSessionView } from '@haus/core/auth';
import type { HubIdentity } from '@haus/core/pairing';

export const WEB_SESSION_COOKIE = 'haus_web_session';
export const WEB_SESSION_COOKIE_SECURE = '__Host-haus_web_session';
export const WEB_PAIR_COOKIE = 'haus_web_pair';
export const WEB_PAIR_COOKIE_SECURE = '__Host-haus_web_pair';
export const WEB_LIVE_SUBPROTOCOL = 'haus-web-live';
export const WEB_LIVE_TICKET_PREFIX = 'ticket.';

const COOKIE_TOKEN_RE = /^([A-Za-z0-9_-]{8,128})\.([A-Za-z0-9_-]{32,128})$/;

export const MEDIA_GET_PATH_RE =
  /^\/api\/(?:cameras\/[^/]+\/(?:snapshot|live\.ts|live\/.+)|events\/[^/]+\/(?:video|original|thumbnail|frame)|brands\/(?:icon|[^/]+\/[^/]+)|commissioning\/entities\/[^/]+\/image)(?:\?.*)?$/;

export interface WebSessionStatusResponse {
  readonly authenticated: boolean;
  readonly hub: HubIdentity;
  readonly transport: {
    readonly secure: boolean;
    readonly browserHttpsPort?: number;
  };
  readonly session?: ClientSessionView;
  readonly csrfToken?: string;
  readonly cluster?: unknown;
  readonly expiresAt?: number;
  readonly idleTimeoutMs?: number;
  readonly pendingPairing?: {
    readonly pairingSessionId: string;
    readonly expiresAt: number;
    readonly firstOnboarding: boolean;
    readonly csrfToken: string;
  };
}

export interface WebChallengeResponse {
  readonly pairingSessionId: string;
  readonly hub: HubIdentity;
  readonly expiresAt: number;
  readonly firstOnboarding: boolean;
  readonly csrfToken: string;
}

export interface WebCompletePairingResponse {
  readonly session: ClientSessionView;
  readonly hub: HubIdentity;
  readonly csrfToken: string;
  readonly cluster?: unknown;
  readonly expiresAt: number;
  readonly idleTimeoutMs: number;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeStringEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function loadOrCreateWebKey(dataDirectory?: string): Buffer {
  if (!dataDirectory) return randomBytes(32);
  const keyPath = join(dataDirectory, '.web-session.key');
  try {
    if (existsSync(keyPath)) {
      const hex = readFileSync(keyPath, 'utf8').trim();
      if (/^[a-f0-9]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
    }
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
    const secret = randomBytes(32);
    const tmp = `${keyPath}.${randomUUID()}.tmp`;
    try {
      writeFileSync(tmp, `${secret.toString('hex')}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(tmp, keyPath);
    } finally {
      rmSync(tmp, { force: true });
    }
    return secret;
  } catch {
    return randomBytes(32);
  }
}

export function isIncomingRequestSecure(req: IncomingMessage): boolean {
  const socket = req.socket as { encrypted?: boolean } | undefined;
  return socket instanceof TLSSocket || socket?.encrypted === true;
}

export function resolveExpectedOrigin(req: IncomingMessage): string | undefined {
  const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
  if (!hostHeader) return undefined;
  const secure = isIncomingRequestSecure(req);
  try {
    const parsed = new URL(`${secure ? 'https' : 'http'}://${hostHeader.toLowerCase()}`);
    return `${parsed.protocol}//${parsed.host.toLowerCase()}`;
  } catch {
    return undefined;
  }
}

export function parseRequestCookies(cookieHeader: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!cookieHeader || cookieHeader.length > 8192) return result;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name || !value || result.has(name)) continue;
    result.set(name, value);
  }
  return result;
}

export function parsePairedCookie(
  value: string | undefined,
): { readonly id: string; readonly secret: string } | undefined {
  if (!value) return undefined;
  const match = COOKIE_TOKEN_RE.exec(value);
  if (!match) return undefined;
  return { id: match[1]!, secret: match[2]! };
}

export function readRequestHeader(req: IncomingMessage, name: string): string | undefined {
  const val = req.headers[name.toLowerCase()];
  if (typeof val === 'string') return val;
  if (Array.isArray(val) && typeof val[0] === 'string') return val[0];
  return undefined;
}

export function hashRequestUserAgent(req: IncomingMessage): string {
  const raw = readRequestHeader(req, 'user-agent') ?? '';
  return sha256Hex(raw.slice(0, 512));
}

export function resolveRemoteIp(req: IncomingMessage): string {
  return req.socket?.remoteAddress?.trim() || 'unknown';
}

export function formatBrowserClientName(userAgent: string | undefined, requested?: string): string {
  const cleaned = requested
    ? Array.from(requested)
        .filter((ch) => {
          const code = ch.charCodeAt(0);
          return code >= 0x20 && code !== 0x7f;
        })
        .join('')
        .trim()
        .slice(0, 64)
    : undefined;
  if (cleaned) return cleaned;
  const ua = userAgent ?? '';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Firefox\//i.test(ua)
      ? 'Firefox'
      : /Chrome\//i.test(ua) && !/Chromium\//i.test(ua)
        ? 'Chrome'
        : /Safari\//i.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /iPhone|iPad/i.test(ua)
    ? 'iOS'
    : /Android/i.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/i.test(ua)
        ? 'macOS'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Linux/i.test(ua)
            ? 'Linux'
            : '';
  return os ? `Haus Web (${browser} · ${os})` : `Haus Web (${browser})`;
}

export function appendSetCookie(reply: FastifyReply, cookie: string): void {
  const existing = reply.getHeader('set-cookie');
  if (Array.isArray(existing)) {
    reply.header('set-cookie', [...existing.map(String), cookie]);
  } else if (typeof existing === 'string' && existing.length > 0) {
    reply.header('set-cookie', [existing, cookie]);
  } else {
    reply.header('set-cookie', cookie);
  }
}

export function formatHttpCookie(
  name: string,
  value: string,
  options: { readonly secure: boolean; readonly maxAgeSeconds?: number },
): string {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (options.secure) parts.push('Secure');
  if (options.maxAgeSeconds !== undefined) parts.push(`Max-Age=${options.maxAgeSeconds}`);
  return parts.join('; ');
}

export function clearWebCookie(
  reply: FastifyReply,
  baseName: string,
  secureName: string,
  secure: boolean,
): void {
  if (secure) {
    appendSetCookie(reply, formatHttpCookie(secureName, '', { secure: true, maxAgeSeconds: 0 }));
  }
  appendSetCookie(reply, formatHttpCookie(baseName, '', { secure: false, maxAgeSeconds: 0 }));
}

export function checkSlidingRateWindow(
  map: Map<string, number[]>,
  key: string,
  now: number,
  maxCount: number,
  windowMs: number,
  record: boolean,
): boolean {
  const kept = (map.get(key) ?? []).filter((at) => now - at < windowMs);
  if (kept.length >= maxCount) {
    map.set(key, kept);
    return false;
  }
  if (record) kept.push(now);
  if (kept.length > 0) map.set(key, kept);
  else map.delete(key);
  return true;
}
