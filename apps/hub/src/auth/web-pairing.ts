/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ClientIdentity, PairingGrant } from '@haus/core/pairing';
import type { HubAuthService } from './service.js';
import {
  WEB_PAIR_COOKIE,
  WEB_PAIR_COOKIE_SECURE,
  appendSetCookie,
  checkSlidingRateWindow,
  clearWebCookie,
  formatBrowserClientName,
  formatHttpCookie,
  hashRequestUserAgent,
  isIncomingRequestSecure,
  parsePairedCookie,
  parseRequestCookies,
  readRequestHeader,
  resolveRemoteIp,
  safeStringEqual,
  sha256Hex,
  type WebChallengeResponse,
} from './web-cookie.js';

const WEB_PAIR_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_WEB_PAIRINGS = 16;
const MAX_CHALLENGES_PER_IP = 6;
const CHALLENGE_WINDOW_MS = 60 * 1000;
const MAX_FAILURES_PER_IP = 5;
const FAILURE_WINDOW_MS = 5 * 60 * 1000;

interface PendingWebPairing {
  readonly pairingSessionId: string;
  readonly bindSecretHash: string;
  readonly csrfToken: string;
  readonly origin: string;
  readonly secureOnly: boolean;
  readonly uaHash: string;
  readonly firstOnboarding: boolean;
  readonly autoCode?: string;
  readonly expiresAt: number;
}

export interface CompletedWebPairingGrant {
  readonly grant: PairingGrant;
  readonly clientId: string;
  readonly secure: boolean;
  readonly uaHash: string;
  readonly origin: string;
}

export class WebPairingCoordinator {
  private readonly pending = new Map<string, PendingWebPairing>();
  private readonly challengeRates = new Map<string, number[]>();
  private readonly failureRates = new Map<string, number[]>();

  constructor(private readonly now: () => number) {}

  pruneExpired(): void {
    const now = this.now();
    for (const [id, entry] of this.pending) {
      if (entry.expiresAt <= now) this.pending.delete(id);
    }
  }

  private readPairCookie(req: IncomingMessage) {
    const secure = isIncomingRequestSecure(req);
    const cookies = parseRequestCookies(readRequestHeader(req, 'cookie'));
    return parsePairedCookie(
      secure ? cookies.get(WEB_PAIR_COOKIE_SECURE) : cookies.get(WEB_PAIR_COOKIE),
    );
  }

  inspectPending(
    req: IncomingMessage,
    reply: FastifyReply,
  ):
    | {
        readonly pairingSessionId: string;
        readonly expiresAt: number;
        readonly firstOnboarding: boolean;
        readonly csrfToken: string;
      }
    | undefined {
    this.pruneExpired();
    const pairCookie = this.readPairCookie(req);
    if (!pairCookie) return undefined;
    const secure = isIncomingRequestSecure(req);
    const entry = this.pending.get(pairCookie.id);
    if (
      entry &&
      entry.expiresAt > this.now() &&
      entry.secureOnly === secure &&
      safeStringEqual(entry.uaHash, hashRequestUserAgent(req)) &&
      safeStringEqual(sha256Hex(pairCookie.secret), entry.bindSecretHash)
    ) {
      return {
        pairingSessionId: entry.pairingSessionId,
        expiresAt: entry.expiresAt,
        firstOnboarding: entry.firstOnboarding,
        csrfToken: entry.csrfToken,
      };
    }
    clearWebCookie(reply, WEB_PAIR_COOKIE, WEB_PAIR_COOKIE_SECURE, secure);
    return undefined;
  }

  start(
    authService: HubAuthService,
    request: FastifyRequest,
    reply: FastifyReply,
    origin: string,
  ): WebChallengeResponse {
    const raw = request.raw;
    this.pruneExpired();

    if (
      !checkSlidingRateWindow(
        this.challengeRates,
        resolveRemoteIp(raw),
        this.now(),
        MAX_CHALLENGES_PER_IP,
        CHALLENGE_WINDOW_MS,
        true,
      )
    ) {
      throw new HttpException({ error: 'pairing_rate_limited' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const existing = this.readPairCookie(raw);
    if (existing) {
      const prev = this.pending.get(existing.id);
      if (prev && safeStringEqual(sha256Hex(existing.secret), prev.bindSecretHash)) {
        authService.pairing.cancelSession(prev.pairingSessionId);
        authService.dismissPendingPairing(prev.pairingSessionId);
        this.pending.delete(prev.pairingSessionId);
      }
    }

    if (this.pending.size >= MAX_PENDING_WEB_PAIRINGS) {
      throw new HttpException({ error: 'too_many_pending_pairings' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const offer = authService.openChallenge({ ttlMs: WEB_PAIR_TTL_MS });
    const secure = isIncomingRequestSecure(raw);
    const bindSecret = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const firstOnboarding = offer.firstOnboarding === true;

    this.pending.set(offer.sessionId, {
      pairingSessionId: offer.sessionId,
      bindSecretHash: sha256Hex(bindSecret),
      csrfToken,
      origin,
      secureOnly: secure,
      uaHash: hashRequestUserAgent(raw),
      firstOnboarding,
      autoCode: firstOnboarding ? offer.challengeCode : undefined,
      expiresAt: offer.expiresAt,
    });

    appendSetCookie(
      reply,
      formatHttpCookie(
        secure ? WEB_PAIR_COOKIE_SECURE : WEB_PAIR_COOKIE,
        `${offer.sessionId}.${bindSecret}`,
        { secure, maxAgeSeconds: Math.ceil(WEB_PAIR_TTL_MS / 1000) },
      ),
    );

    return {
      pairingSessionId: offer.sessionId,
      hub: offer.hub,
      expiresAt: offer.expiresAt,
      firstOnboarding,
      csrfToken,
    };
  }

  confirm(
    authService: HubAuthService,
    request: FastifyRequest,
    reply: FastifyReply,
    origin: string,
    body: {
      readonly pairingSessionId?: string;
      readonly challengeCode?: string;
      readonly clientName?: string;
    },
  ): CompletedWebPairingGrant {
    const raw = request.raw;
    this.pruneExpired();

    const remoteIp = resolveRemoteIp(raw);
    if (
      !checkSlidingRateWindow(
        this.failureRates,
        remoteIp,
        this.now(),
        MAX_FAILURES_PER_IP,
        FAILURE_WINDOW_MS,
        false,
      )
    ) {
      throw new HttpException({ error: 'pairing_rate_limited' }, HttpStatus.TOO_MANY_REQUESTS);
    }

    const secure = isIncomingRequestSecure(raw);
    const pairCookie = this.readPairCookie(raw);
    const requestedSessionId = body?.pairingSessionId?.trim();
    if (!pairCookie || !requestedSessionId || pairCookie.id !== requestedSessionId) {
      throw new HttpException({ error: 'pairing_session_mismatch' }, HttpStatus.UNAUTHORIZED);
    }

    const entry = this.pending.get(pairCookie.id);
    if (!entry) {
      clearWebCookie(reply, WEB_PAIR_COOKIE, WEB_PAIR_COOKIE_SECURE, secure);
      throw new HttpException({ error: 'pairing_expired' }, HttpStatus.UNAUTHORIZED);
    }

    const csrfHeader = readRequestHeader(raw, 'x-haus-csrf')?.trim() ?? '';
    const uaHash = hashRequestUserAgent(raw);
    if (
      !safeStringEqual(sha256Hex(pairCookie.secret), entry.bindSecretHash) ||
      !csrfHeader ||
      !safeStringEqual(csrfHeader, entry.csrfToken) ||
      entry.origin !== origin ||
      entry.secureOnly !== secure ||
      !safeStringEqual(entry.uaHash, uaHash)
    ) {
      throw new HttpException({ error: 'pairing_binding_invalid' }, HttpStatus.FORBIDDEN);
    }

    // Consume pending binding atomically (single-use prevents replay/races).
    this.pending.delete(entry.pairingSessionId);
    clearWebCookie(reply, WEB_PAIR_COOKIE, WEB_PAIR_COOKIE_SECURE, secure);

    if (entry.expiresAt <= this.now()) {
      authService.dismissPendingPairing(entry.pairingSessionId);
      throw new HttpException({ error: 'pairing_expired' }, HttpStatus.UNAUTHORIZED);
    }

    const submittedCode = (body.challengeCode ?? '').replace(/[\s-]+/g, '').toUpperCase();
    const allowAuto = entry.firstOnboarding && !authService.hasAdminSessions();
    const effectiveCode = allowAuto && !submittedCode ? (entry.autoCode ?? '') : submittedCode;
    if (!effectiveCode) {
      authService.pairing.cancelSession(entry.pairingSessionId);
      authService.dismissPendingPairing(entry.pairingSessionId);
      this.recordFailure(remoteIp);
      throw new HttpException({ error: 'invalid_pairing_code' }, HttpStatus.UNAUTHORIZED);
    }

    const identity = authService.getIdentity();
    const clientId = `${secure ? 'web-tls' : 'web'}-${randomUUID()}`;
    const client: ClientIdentity = {
      clientId,
      clientName: formatBrowserClientName(readRequestHeader(raw, 'user-agent'), body.clientName),
      role: 'admin',
    };

    try {
      const grant = authService.confirmChallenge({
        sessionId: entry.pairingSessionId,
        client,
        challengeCode: effectiveCode,
        expectedHomeId: identity.homeId,
      });
      return { grant, clientId, secure, uaHash, origin };
    } catch (error: unknown) {
      this.recordFailure(remoteIp);
      const msg = error instanceof Error ? error.message : 'pairing_rejected';
      throw new HttpException(
        { error: msg },
        msg === 'wrong_home' || msg === 'spoofed_hub'
          ? HttpStatus.FORBIDDEN
          : HttpStatus.UNAUTHORIZED,
      );
    }
  }

  cancel(
    authService: HubAuthService,
    request: FastifyRequest,
    reply: FastifyReply,
  ): { readonly cancelled: boolean } {
    const raw = request.raw;
    const secure = isIncomingRequestSecure(raw);
    const pairCookie = this.readPairCookie(raw);
    clearWebCookie(reply, WEB_PAIR_COOKIE, WEB_PAIR_COOKIE_SECURE, secure);
    if (!pairCookie) return { cancelled: false };

    const entry = this.pending.get(pairCookie.id);
    if (!entry || !safeStringEqual(sha256Hex(pairCookie.secret), entry.bindSecretHash)) {
      return { cancelled: false };
    }
    this.pending.delete(entry.pairingSessionId);
    authService.pairing.cancelSession(entry.pairingSessionId);
    authService.dismissPendingPairing(entry.pairingSessionId);
    return { cancelled: true };
  }

  private recordFailure(remoteIp: string): void {
    checkSlidingRateWindow(
      this.failureRates,
      remoteIp,
      this.now(),
      MAX_FAILURES_PER_IP,
      FAILURE_WINDOW_MS,
      true,
    );
  }
}
