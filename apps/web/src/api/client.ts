/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ClientSessionView } from '@haus/core/auth';
import type { HubIdentity } from '@haus/core/pairing';

export interface WebPendingPairingInfo {
  readonly pairingSessionId: string;
  readonly expiresAt: number;
  readonly firstOnboarding: boolean;
  readonly csrfToken: string;
}

export interface WebTransportInfo {
  readonly secure: boolean;
  readonly browserHttpsPort?: number;
}

export interface WebAuthStatus {
  readonly authenticated: boolean;
  readonly hub: HubIdentity;
  readonly transport: WebTransportInfo;
  readonly session?: ClientSessionView;
  readonly csrfToken?: string;
  readonly cluster?: unknown;
  readonly expiresAt?: number;
  readonly idleTimeoutMs?: number;
  readonly pendingPairing?: WebPendingPairingInfo;
}

export interface WebChallengeOffer {
  readonly pairingSessionId: string;
  readonly hub: HubIdentity;
  readonly expiresAt: number;
  readonly firstOnboarding: boolean;
  readonly csrfToken: string;
}

export interface WebPairingResult {
  readonly session: ClientSessionView;
  readonly hub: HubIdentity;
  readonly csrfToken: string;
  readonly cluster?: unknown;
  readonly expiresAt: number;
  readonly idleTimeoutMs: number;
}

export interface WebLiveTicket {
  readonly ticket: string;
  readonly expiresAt: number;
}

export class WebApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'WebApiError';
  }
}

const MUTATION_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function normalizeRelativeApiPath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed.startsWith('/')) return `/${trimmed}`;
  if (trimmed.startsWith('//')) throw new Error('Cross-origin API paths are forbidden.');
  return trimmed;
}

function parseErrorCode(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const rec = payload as Record<string, unknown>;
  if (typeof rec.error === 'string' && rec.error) return rec.error;
  if (typeof rec.message === 'string' && rec.message) return rec.message;
  return undefined;
}

const ERROR_MESSAGES: Readonly<Record<string, string>> = {
  invalid_pairing_code: 'That pairing code did not match. Request a new code and try again.',
  pairing_expired: 'The pairing code expired. Request a new code.',
  pairing_session_expired: 'The pairing session expired. Request a new code.',
  pairing_cookie_missing: 'Browser pairing session expired. Request a new code.',
  pairing_binding_mismatch: 'Pairing session mismatch. Request a new code.',
  pairing_session_mismatch: 'Pairing session mismatch. Request a new code.',
  pairing_rate_limited: 'Too many pairing attempts. Wait a minute before trying again.',
  too_many_pending_pairings: 'Too many pending pairing requests on this Hub. Try again shortly.',
  wrong_home: 'This pairing request belongs to a different home.',
  invalid_csrf_token: 'Security token expired. Reloading session…',
  authentication_required: 'Browser session ended. Pair again to continue.',
  invalid_credentials: 'Browser session was revoked. Pair again to continue.',
  reauth_required: 'Browser session expired. Pair again to continue.',
};

export function describeWebError(error: unknown, fallback: string): string {
  if (error instanceof WebApiError) {
    if (error.code && ERROR_MESSAGES[error.code]) return ERROR_MESSAGES[error.code];
    return error.message || fallback;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * Same-origin browser HTTP transport for Haus Hub web sessions.
 * All credentials live exclusively inside HttpOnly SameSite=Strict cookies managed by the Hub;
 * JS memory only holds the session-derived CSRF token for mutating requests.
 */
export class WebHubTransport {
  private sessionCsrf: string | null = null;
  private pairingCsrf: string | null = null;

  constructor(private readonly onUnauthorized?: () => void) {}

  get csrfToken(): string | null {
    return this.sessionCsrf;
  }

  clearTokens(): void {
    this.sessionCsrf = null;
    this.pairingCsrf = null;
  }

  private async requestJson<T>(
    path: string,
    init: {
      readonly method?: string;
      readonly body?: unknown;
      readonly csrf?: string | null;
      readonly signal?: AbortSignal;
      readonly triggerUnauthorized?: boolean;
    } = {},
  ): Promise<T> {
    const method = (init.method ?? 'GET').toUpperCase();
    const url = normalizeRelativeApiPath(path);
    const headers: Record<string, string> = {
      'X-Haus-Client': '1',
      Accept: 'application/json',
    };
    if (MUTATION_METHODS.has(method)) {
      const token = init.csrf !== undefined ? init.csrf : this.sessionCsrf;
      if (token) headers['X-Haus-Csrf'] = token;
    }
    let body: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(init.body);
    }

    const response = await fetch(url, {
      method,
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: init.signal,
    });

    const contentType = response.headers.get('content-type') ?? '';
    const rawText = await response.text();
    let parsed: unknown = undefined;
    if (rawText) {
      if (
        contentType.includes('application/json') ||
        rawText.startsWith('{') ||
        rawText.startsWith('[')
      ) {
        try {
          parsed = JSON.parse(rawText) as unknown;
        } catch {
          parsed = rawText;
        }
      } else {
        parsed = rawText;
      }
    }

    if (!response.ok) {
      const code = parseErrorCode(parsed);
      if (response.status === 401 && init.triggerUnauthorized !== false) {
        this.sessionCsrf = null;
        this.onUnauthorized?.();
      }
      const message = code
        ? `Hub request failed (${response.status}: ${code}).`
        : `Hub request failed (${response.status}).`;
      throw new WebApiError(message, response.status, code);
    }

    return parsed as T;
  }

  async getStatus(signal?: AbortSignal): Promise<WebAuthStatus> {
    const status = await this.requestJson<WebAuthStatus>('/api/web/auth/status', {
      method: 'GET',
      signal,
      triggerUnauthorized: false,
    });
    this.sessionCsrf = status.authenticated && status.csrfToken ? status.csrfToken : null;
    this.pairingCsrf = !status.authenticated ? (status.pendingPairing?.csrfToken ?? null) : null;
    return status;
  }

  async startPairing(): Promise<WebChallengeOffer> {
    const offer = await this.requestJson<WebChallengeOffer>('/api/web/auth/challenge', {
      method: 'POST',
      csrf: null,
      triggerUnauthorized: false,
    });
    this.pairingCsrf = offer.csrfToken;
    return offer;
  }

  async completePairing(input: {
    readonly pairingSessionId: string;
    readonly challengeCode?: string;
    readonly clientName?: string;
  }): Promise<WebPairingResult> {
    const result = await this.requestJson<WebPairingResult>('/api/web/auth/complete', {
      method: 'POST',
      body: input,
      csrf: this.pairingCsrf,
      triggerUnauthorized: false,
    });
    this.pairingCsrf = null;
    this.sessionCsrf = result.csrfToken;
    return result;
  }

  async cancelPairing(): Promise<void> {
    await this.requestJson<{ readonly cancelled: boolean }>('/api/web/auth/cancel', {
      method: 'POST',
      csrf: this.pairingCsrf,
      triggerUnauthorized: false,
    }).catch(() => undefined);
    this.pairingCsrf = null;
  }

  async refreshSession(): Promise<{ readonly csrfToken: string; readonly expiresAt: number }> {
    const renewed = await this.requestJson<{
      readonly csrfToken: string;
      readonly expiresAt: number;
    }>('/api/web/auth/refresh', {
      method: 'POST',
      csrf: this.sessionCsrf,
      triggerUnauthorized: true,
    });
    this.sessionCsrf = renewed.csrfToken;
    return renewed;
  }

  async logout(): Promise<void> {
    try {
      await this.requestJson<{ readonly status: string }>('/api/web/auth/logout', {
        method: 'POST',
        csrf: this.sessionCsrf,
        triggerUnauthorized: false,
      });
    } finally {
      this.clearTokens();
    }
  }

  issueLiveTicket(signal?: AbortSignal): Promise<WebLiveTicket> {
    return this.requestJson<WebLiveTicket>('/api/web/auth/live-ticket', {
      method: 'POST',
      csrf: this.sessionCsrf,
      signal,
      triggerUnauthorized: true,
    });
  }

  api<T = unknown>(
    path: string,
    init: { readonly method?: string; readonly body?: unknown; readonly signal?: AbortSignal } = {},
  ): Promise<T> {
    return this.requestJson<T>(path, { ...init, triggerUnauthorized: true });
  }

  async fetchBlob(path: string, signal?: AbortSignal): Promise<Blob> {
    const url = normalizeRelativeApiPath(path);
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'X-Haus-Client': '1' },
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) {
      if (response.status === 401) {
        this.sessionCsrf = null;
        this.onUnauthorized?.();
      }
      throw new WebApiError(`Media request failed (${response.status}).`, response.status);
    }
    return response.blob();
  }

  async postBinary(
    path: string,
    body: BodyInit,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const url = normalizeRelativeApiPath(path);
    const headers: Record<string, string> = {
      'X-Haus-Client': '1',
      'Content-Type': contentType,
    };
    if (this.sessionCsrf) headers['X-Haus-Csrf'] = this.sessionCsrf;
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
    if (response.status === 401) {
      this.sessionCsrf = null;
      this.onUnauthorized?.();
    }
    return response;
  }
}
