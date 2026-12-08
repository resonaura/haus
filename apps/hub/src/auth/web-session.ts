/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHmac, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { HttpException, HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ClientSession } from '@haus/core/auth';
import { HubConnectionSecurity } from '../http/security.js';
import { HubAuthService } from './service.js';
import { hashSessionSecret } from './session-row.js';
import { HUB_AUTH_SERVICE, HUB_WEB_DATA_DIR } from './tokens.js';
import {
  MEDIA_GET_PATH_RE,
  WEB_LIVE_SUBPROTOCOL,
  WEB_LIVE_TICKET_PREFIX,
  WEB_PAIR_COOKIE,
  WEB_PAIR_COOKIE_SECURE,
  WEB_SESSION_COOKIE,
  WEB_SESSION_COOKIE_SECURE,
  appendSetCookie,
  clearWebCookie,
  formatHttpCookie,
  hashRequestUserAgent,
  isIncomingRequestSecure,
  loadOrCreateWebKey,
  parsePairedCookie,
  parseRequestCookies,
  readRequestHeader,
  resolveExpectedOrigin,
  safeStringEqual,
  type WebChallengeResponse,
  type WebCompletePairingResponse,
  type WebSessionStatusResponse,
} from './web-cookie.js';
import { WebPairingCoordinator } from './web-pairing.js';

const WEB_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const WEB_SESSION_IDLE_MS = 2 * 60 * 60 * 1000;
const WEB_LIVE_TICKET_TTL_MS = 15 * 1000;
const MAX_TICKETS_PER_SESSION = 4;

interface WebSessionBinding {
  readonly sessionId: string;
  readonly clientId: string;
  readonly secureOnly: boolean;
  readonly uaHash: string;
  readonly origin: string;
  refreshToken?: string;
  lastActivityAt: number;
}

interface PendingLiveTicket {
  readonly ticket: string;
  readonly sessionId: string;
  readonly origin: string;
  readonly secureOnly: boolean;
  readonly uaHash: string;
  readonly expiresAt: number;
}

@Injectable()
export class HubWebSessionService {
  private readonly webKey: Buffer;
  private readonly pairing: WebPairingCoordinator;
  private readonly sessions = new Map<string, WebSessionBinding>();
  private readonly liveTickets = new Map<string, PendingLiveTicket>();
  private readonly now: () => number;

  constructor(
    @Optional()
    @Inject(HUB_AUTH_SERVICE)
    private readonly authService?: HubAuthService,
    @Optional()
    private readonly connectionSecurity?: HubConnectionSecurity,
    @Optional()
    @Inject(HUB_WEB_DATA_DIR)
    dataDirectory?: string,
  ) {
    this.webKey = loadOrCreateWebKey(dataDirectory);
    this.now = () => Date.now();
    this.pairing = new WebPairingCoordinator(this.now);
    this.authService?.onClientRevoked?.((clientId, sessionId) => {
      for (const [id, binding] of this.sessions) {
        if (binding.clientId === clientId || (sessionId && id === sessionId)) {
          this.sessions.delete(id);
        }
      }
      for (const [ticketId, ticket] of this.liveTickets) {
        if (sessionId && ticket.sessionId === sessionId) {
          this.liveTickets.delete(ticketId);
        }
      }
    });
  }

  private requireAuthService(): HubAuthService {
    if (!this.authService) {
      throw new HttpException(
        { error: 'auth_service_unavailable' },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.authService;
  }

  private deriveCsrfToken(sessionId: string, tokenHash: string): string {
    return createHmac('sha256', this.webKey)
      .update(`csrf:v1:${sessionId}:${tokenHash}`)
      .digest('base64url');
  }

  private pruneExpired(): void {
    const now = this.now();
    this.pairing.pruneExpired();
    for (const [id, ticket] of this.liveTickets) {
      if (ticket.expiresAt <= now) this.liveTickets.delete(id);
    }
    for (const [id, binding] of this.sessions) {
      if (now - binding.lastActivityAt > WEB_SESSION_IDLE_MS) this.sessions.delete(id);
    }
  }

  private assertNotCrossSite(req: IncomingMessage): void {
    const fetchSite = readRequestHeader(req, 'sec-fetch-site')?.toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
      throw new HttpException({ error: 'cross_site_request_blocked' }, HttpStatus.FORBIDDEN);
    }
    const originHeader = readRequestHeader(req, 'origin')?.trim();
    if (!originHeader) return;
    const expectedOrigin = resolveExpectedOrigin(req);
    let normalizedOrigin: string;
    try {
      normalizedOrigin = new URL(originHeader).origin.toLowerCase();
    } catch {
      throw new HttpException({ error: 'origin_mismatch' }, HttpStatus.FORBIDDEN);
    }
    if (!expectedOrigin || normalizedOrigin !== expectedOrigin) {
      throw new HttpException({ error: 'origin_mismatch' }, HttpStatus.FORBIDDEN);
    }
  }

  assertSameOriginMutation(req: IncomingMessage): string {
    this.assertNotCrossSite(req);
    if (readRequestHeader(req, 'x-haus-client') !== '1') {
      throw new HttpException({ error: 'client_header_required' }, HttpStatus.FORBIDDEN);
    }
    const expectedOrigin = resolveExpectedOrigin(req);
    const originHeader = readRequestHeader(req, 'origin')?.trim();
    if (!expectedOrigin || !originHeader) {
      throw new HttpException({ error: 'origin_required' }, HttpStatus.FORBIDDEN);
    }
    return expectedOrigin;
  }

  private readSessionCookie(req: IncomingMessage) {
    const secure = isIncomingRequestSecure(req);
    const cookies = parseRequestCookies(readRequestHeader(req, 'cookie'));
    return parsePairedCookie(
      secure ? cookies.get(WEB_SESSION_COOKIE_SECURE) : cookies.get(WEB_SESSION_COOKIE),
    );
  }

  resolveCookieSession(req: IncomingMessage): {
    readonly session: ClientSession;
    readonly csrfToken: string;
    readonly binding: WebSessionBinding;
  } | null {
    this.pruneExpired();
    if (!this.authService) return null;
    const parsed = this.readSessionCookie(req);
    if (!parsed) return null;
    const session = this.authService.verifyToken(parsed.secret, this.now());
    if (!session || session.sessionId !== parsed.id || !session.clientId.startsWith('web-')) {
      return null;
    }

    const secure = isIncomingRequestSecure(req);
    const requiresTls = session.clientId.startsWith('web-tls-');
    if (requiresTls && !secure) return null;

    const uaHash = hashRequestUserAgent(req);
    const expectedOrigin = resolveExpectedOrigin(req) ?? '';
    let binding = this.sessions.get(session.sessionId);
    if (binding) {
      if (binding.secureOnly && !secure) return null;
      if (!safeStringEqual(binding.uaHash, uaHash)) return null;
      if (expectedOrigin && binding.origin && binding.origin !== expectedOrigin) return null;
      if (this.now() - binding.lastActivityAt > WEB_SESSION_IDLE_MS) {
        this.sessions.delete(session.sessionId);
        return null;
      }
      binding.lastActivityAt = this.now();
    } else {
      binding = {
        sessionId: session.sessionId,
        clientId: session.clientId,
        secureOnly: requiresTls,
        uaHash,
        origin: expectedOrigin,
        lastActivityAt: this.now(),
      };
      this.sessions.set(session.sessionId, binding);
    }

    return {
      session,
      csrfToken: this.deriveCsrfToken(session.sessionId, session.token),
      binding,
    };
  }

  authenticateHttpRequest(request: FastifyRequest): ClientSession | null {
    const raw = request.raw;
    const resolved = this.resolveCookieSession(raw);
    if (!resolved) return null;

    this.assertNotCrossSite(raw);
    const method = (request.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      this.assertSameOriginMutation(raw);
      const presentedCsrf = readRequestHeader(raw, 'x-haus-csrf')?.trim() ?? '';
      if (!presentedCsrf || !safeStringEqual(presentedCsrf, resolved.csrfToken)) {
        throw new HttpException({ error: 'invalid_csrf_token' }, HttpStatus.FORBIDDEN);
      }
      return resolved.session;
    }

    if (readRequestHeader(raw, 'x-haus-client') === '1') return resolved.session;
    const rawUrl = raw.url ?? '/';
    const fetchDest = readRequestHeader(raw, 'sec-fetch-dest')?.toLowerCase();
    const fetchSite = readRequestHeader(raw, 'sec-fetch-site')?.toLowerCase();
    const isMediaDest = fetchDest === 'image' || fetchDest === 'video' || fetchDest === 'audio';
    if (
      MEDIA_GET_PATH_RE.test(rawUrl) &&
      (fetchSite === 'same-origin' || (!fetchSite && isMediaDest))
    ) {
      return resolved.session;
    }
    throw new HttpException({ error: 'client_header_required' }, HttpStatus.FORBIDDEN);
  }

  async getStatus(request: FastifyRequest, reply: FastifyReply): Promise<WebSessionStatusResponse> {
    const authService = this.requireAuthService();
    const raw = request.raw;
    this.assertNotCrossSite(raw);
    const secure = isIncomingRequestSecure(raw);
    const browserHttps = this.connectionSecurity?.browserHttps();
    const transport = { secure, ...(browserHttps ? { browserHttpsPort: browserHttps.port } : {}) };
    const hub = authService.getIdentity();

    const resolved = this.resolveCookieSession(raw);
    if (resolved) {
      const view = await authService.getSession(resolved.session.sessionId);
      if (view && view.state === 'active') {
        const cluster = authService.getAuthenticatedClusterInfo();
        return {
          authenticated: true,
          hub,
          transport,
          session: view,
          csrfToken: resolved.csrfToken,
          ...(cluster ? { cluster } : {}),
          expiresAt: resolved.session.expiresAt,
          idleTimeoutMs: WEB_SESSION_IDLE_MS,
        };
      }
    }

    if (this.readSessionCookie(raw)) {
      clearWebCookie(reply, WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE, secure);
    }

    const pendingPairing = this.pairing.inspectPending(raw, reply);
    return {
      authenticated: false,
      hub,
      transport,
      ...(pendingPairing ? { pendingPairing } : {}),
    };
  }

  startPairing(request: FastifyRequest, reply: FastifyReply): WebChallengeResponse {
    const authService = this.requireAuthService();
    const origin = this.assertSameOriginMutation(request.raw);
    return this.pairing.start(authService, request, reply, origin);
  }

  async completePairing(
    request: FastifyRequest,
    reply: FastifyReply,
    body: {
      readonly pairingSessionId?: string;
      readonly challengeCode?: string;
      readonly clientName?: string;
    },
  ): Promise<WebCompletePairingResponse> {
    const authService = this.requireAuthService();
    const origin = this.assertSameOriginMutation(request.raw);
    const confirmed = this.pairing.confirm(authService, request, reply, origin, body);

    const paired = await authService.pair(confirmed.grant, { ttlMs: WEB_SESSION_TTL_MS });
    const csrfToken = this.deriveCsrfToken(
      paired.credentials.sessionId,
      hashSessionSecret(paired.credentials.sessionToken),
    );

    this.sessions.set(paired.credentials.sessionId, {
      sessionId: paired.credentials.sessionId,
      clientId: confirmed.clientId,
      secureOnly: confirmed.secure,
      uaHash: confirmed.uaHash,
      origin: confirmed.origin,
      refreshToken: paired.credentials.refreshToken,
      lastActivityAt: this.now(),
    });

    appendSetCookie(
      reply,
      formatHttpCookie(
        confirmed.secure ? WEB_SESSION_COOKIE_SECURE : WEB_SESSION_COOKIE,
        `${paired.credentials.sessionId}.${paired.credentials.sessionToken}`,
        { secure: confirmed.secure },
      ),
    );

    const cluster = authService.getAuthenticatedClusterInfo();
    return {
      session: paired.session,
      hub: authService.getIdentity(),
      csrfToken,
      ...(cluster ? { cluster } : {}),
      expiresAt: paired.credentials.expiresAt,
      idleTimeoutMs: WEB_SESSION_IDLE_MS,
    };
  }

  cancelPairing(request: FastifyRequest, reply: FastifyReply): { readonly cancelled: boolean } {
    const authService = this.requireAuthService();
    this.assertSameOriginMutation(request.raw);
    return this.pairing.cancel(authService, request, reply);
  }

  async refreshSession(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ readonly csrfToken: string; readonly expiresAt: number }> {
    const authService = this.requireAuthService();
    const raw = request.raw;
    this.assertSameOriginMutation(raw);
    const resolved = this.resolveCookieSession(raw);
    if (!resolved) {
      throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
    }
    const csrfHeader = readRequestHeader(raw, 'x-haus-csrf')?.trim() ?? '';
    if (!csrfHeader || !safeStringEqual(csrfHeader, resolved.csrfToken)) {
      throw new HttpException({ error: 'invalid_csrf_token' }, HttpStatus.FORBIDDEN);
    }

    const secure = isIncomingRequestSecure(raw);
    const refreshToken = resolved.binding.refreshToken;
    if (!refreshToken) {
      return { csrfToken: resolved.csrfToken, expiresAt: resolved.session.expiresAt };
    }

    const refreshed = await authService.refresh(resolved.session.sessionId, refreshToken, {
      ttlMs: WEB_SESSION_TTL_MS,
    });
    if (refreshed.status !== 'renewed' || !refreshed.credentials) {
      this.sessions.delete(resolved.session.sessionId);
      clearWebCookie(reply, WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE, secure);
      throw new HttpException(
        { error: refreshed.error ?? 'reauth_required' },
        HttpStatus.UNAUTHORIZED,
      );
    }

    resolved.binding.refreshToken = refreshed.credentials.refreshToken;
    resolved.binding.lastActivityAt = this.now();
    const nextCsrf = this.deriveCsrfToken(
      refreshed.credentials.sessionId,
      hashSessionSecret(refreshed.credentials.sessionToken),
    );
    appendSetCookie(
      reply,
      formatHttpCookie(
        secure ? WEB_SESSION_COOKIE_SECURE : WEB_SESSION_COOKIE,
        `${refreshed.credentials.sessionId}.${refreshed.credentials.sessionToken}`,
        { secure },
      ),
    );
    return { csrfToken: nextCsrf, expiresAt: refreshed.credentials.expiresAt };
  }

  async logout(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ readonly status: 'logged_out' }> {
    const authService = this.requireAuthService();
    const raw = request.raw;
    this.assertSameOriginMutation(raw);
    const secure = isIncomingRequestSecure(raw);
    const resolved = this.resolveCookieSession(raw);
    if (resolved) {
      const csrfHeader = readRequestHeader(raw, 'x-haus-csrf')?.trim() ?? '';
      if (!csrfHeader || !safeStringEqual(csrfHeader, resolved.csrfToken)) {
        throw new HttpException({ error: 'invalid_csrf_token' }, HttpStatus.FORBIDDEN);
      }
      this.sessions.delete(resolved.session.sessionId);
      await authService.logout(resolved.session.sessionId);
    }
    clearWebCookie(reply, WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE, secure);
    clearWebCookie(reply, WEB_PAIR_COOKIE, WEB_PAIR_COOKIE_SECURE, secure);
    return { status: 'logged_out' };
  }

  issueLiveTicket(request: FastifyRequest): {
    readonly ticket: string;
    readonly expiresAt: number;
  } {
    const raw = request.raw;
    const origin = this.assertSameOriginMutation(raw);
    const resolved = this.resolveCookieSession(raw);
    if (!resolved) {
      throw new HttpException({ error: 'authentication_required' }, HttpStatus.UNAUTHORIZED);
    }
    const csrfHeader = readRequestHeader(raw, 'x-haus-csrf')?.trim() ?? '';
    if (!csrfHeader || !safeStringEqual(csrfHeader, resolved.csrfToken)) {
      throw new HttpException({ error: 'invalid_csrf_token' }, HttpStatus.FORBIDDEN);
    }

    this.pruneExpired();
    let activeForSession = 0;
    for (const existing of this.liveTickets.values()) {
      if (existing.sessionId === resolved.session.sessionId) activeForSession += 1;
    }
    if (activeForSession >= MAX_TICKETS_PER_SESSION) {
      throw new HttpException({ error: 'live_ticket_limit' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + WEB_LIVE_TICKET_TTL_MS;
    this.liveTickets.set(ticket, {
      ticket,
      sessionId: resolved.session.sessionId,
      origin,
      secureOnly: isIncomingRequestSecure(raw),
      uaHash: hashRequestUserAgent(raw),
      expiresAt,
    });
    return { ticket, expiresAt };
  }

  consumeLiveUpgrade(req: IncomingMessage): ClientSession | null {
    this.pruneExpired();
    const expectedOrigin = resolveExpectedOrigin(req);
    const originHeader = readRequestHeader(req, 'origin')?.trim();
    if (!expectedOrigin || !originHeader) return null;
    let normalizedOrigin: string;
    try {
      normalizedOrigin = new URL(originHeader).origin.toLowerCase();
    } catch {
      return null;
    }
    if (normalizedOrigin !== expectedOrigin) return null;

    const resolved = this.resolveCookieSession(req);
    if (!resolved) return null;

    const protocols = (readRequestHeader(req, 'sec-websocket-protocol') ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (!protocols.includes(WEB_LIVE_SUBPROTOCOL)) return null;
    const ticketEntry = protocols.find((entry) => entry.startsWith(WEB_LIVE_TICKET_PREFIX));
    if (!ticketEntry) return null;
    const ticketId = ticketEntry.slice(WEB_LIVE_TICKET_PREFIX.length);
    const pending = this.liveTickets.get(ticketId);
    if (!pending) return null;
    this.liveTickets.delete(ticketId);

    if (
      pending.expiresAt <= this.now() ||
      pending.sessionId !== resolved.session.sessionId ||
      pending.origin !== normalizedOrigin ||
      pending.secureOnly !== isIncomingRequestSecure(req) ||
      !safeStringEqual(pending.uaHash, hashRequestUserAgent(req))
    ) {
      return null;
    }
    return resolved.session;
  }
}
