/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import type { HubAuthService } from '../../src/auth/service.js';
import { createNestApp } from '../../src/nest.js';

const TEST_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) HausWebSecurityTest/1.0';

function extractSetCookies(res: Response): string[] {
  const withGetSetCookie = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') return withGetSetCookie.getSetCookie();
  const raw = res.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function cookiePairFrom(setCookies: readonly string[], name: string): string | undefined {
  for (const header of setCookies) {
    const first = header.split(';', 1)[0]?.trim() ?? '';
    if (first.startsWith(`${name}=`)) return first;
  }
  return undefined;
}

function cookieHeaderLine(setCookies: readonly string[], name: string): string | undefined {
  return setCookies.find((header) => header.trim().startsWith(`${name}=`));
}

function browserHeaders(
  origin: string,
  extra: Record<string, string | undefined> = {},
): Record<string, string> {
  const out: Record<string, string> = {
    Origin: origin,
    'User-Agent': TEST_UA,
    'X-Haus-Client': '1',
    'Sec-Fetch-Site': 'same-origin',
  };
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

async function startDisposableHub() {
  const dir = mkdtempSync(join(tmpdir(), 'haus-web-auth-test-'));
  const app = await createNestApp({ dataDirectory: dir });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const origin = `http://127.0.0.1:${port}`;
  const authService = app.get<HubAuthService>(HUB_AUTH_SERVICE);
  return { dir, app, origin, wsUrl: `ws://127.0.0.1:${port}/api/live`, authService };
}

describe('Hub session-bound web pairing & security', () => {
  describe('First-time Hub onboarding via browser', () => {
    let dir: string;
    let app: INestApplication;
    let origin: string;

    beforeAll(async () => {
      const hub = await startDisposableHub();
      dir = hub.dir;
      app = hub.app;
      origin = hub.origin;
    });

    afterAll(async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('pairs first browser cleanly with HttpOnly session-only cookie and zero JS-exposed tokens', async () => {
      const statusRes = await fetch(`${origin}/api/web/auth/status`, {
        headers: { 'User-Agent': TEST_UA, 'X-Haus-Client': '1' },
      });
      expect(statusRes.status).toBe(200);
      expect(statusRes.headers.get('cache-control')).toContain('no-store');
      const status = (await statusRes.json()) as {
        authenticated: boolean;
        hub: { hubId: string; homeId: string; onboarded?: boolean };
        transport: { secure: boolean };
      };
      expect(status.authenticated).toBe(false);
      expect(status.hub.onboarded).toBe(false);
      expect(status.transport.secure).toBe(false);

      const challengeRes = await fetch(`${origin}/api/web/auth/challenge`, {
        method: 'POST',
        headers: browserHeaders(origin),
      });
      expect(challengeRes.status).toBe(201);
      const challengeCookies = extractSetCookies(challengeRes);
      const pairCookieLine = cookieHeaderLine(challengeCookies, 'haus_web_pair');
      expect(pairCookieLine).toContain('HttpOnly');
      expect(pairCookieLine).toContain('SameSite=Strict');
      const pairCookie = cookiePairFrom(challengeCookies, 'haus_web_pair')!;
      const challenge = (await challengeRes.json()) as {
        pairingSessionId: string;
        firstOnboarding: boolean;
        csrfToken: string;
      };
      expect(challenge.firstOnboarding).toBe(true);
      expect(challenge.csrfToken.length).toBeGreaterThan(20);

      const completeRes = await fetch(`${origin}/api/web/auth/complete`, {
        method: 'POST',
        headers: browserHeaders(origin, {
          'X-Haus-Csrf': challenge.csrfToken,
          'Content-Type': 'application/json',
          Cookie: pairCookie,
        }),
        body: JSON.stringify({
          pairingSessionId: challenge.pairingSessionId,
          clientName: 'First Admin Browser',
        }),
      });
      expect(completeRes.status).toBe(200);
      const sessionCookieLine = cookieHeaderLine(extractSetCookies(completeRes), 'haus_web_session');
      expect(sessionCookieLine).toContain('HttpOnly');
      expect(sessionCookieLine).toContain('SameSite=Strict');
      expect(sessionCookieLine).toContain('Path=/');
      expect(sessionCookieLine).not.toMatch(/Max-Age=|Expires=/i);

      const pairedBody = (await completeRes.json()) as Record<string, unknown>;
      expect(pairedBody.csrfToken).toBeTypeOf('string');
      for (const forbidden of ['token', 'sessionToken', 'refreshToken', 'credentials']) {
        expect(forbidden in pairedBody).toBe(false);
      }

      // Replaying the same pairing cookie MUST fail (atomic single-use).
      const replayRes = await fetch(`${origin}/api/web/auth/complete`, {
        method: 'POST',
        headers: browserHeaders(origin, {
          'X-Haus-Csrf': challenge.csrfToken,
          'Content-Type': 'application/json',
          Cookie: pairCookie,
        }),
        body: JSON.stringify({ pairingSessionId: challenge.pairingSessionId }),
      });
      expect(replayRes.status).toBe(401);
      expect((await replayRes.json()) as { error: string }).toEqual({ error: 'pairing_expired' });
    });
  });

  describe('Onboarded Hub pairing, CSRF, Origin, rotation, live WS & revocation', () => {
    let dir: string;
    let app: INestApplication;
    let origin: string;
    let wsUrl: string;
    let authService: HubAuthService;
    let adminBearer: string;

    beforeAll(async () => {
      const hub = await startDisposableHub();
      dir = hub.dir;
      app = hub.app;
      origin = hub.origin;
      wsUrl = hub.wsUrl;
      authService = hub.authService;

      // Pair an initial native admin client so the Hub is already onboarded.
      const offer = authService.openChallenge(undefined);
      expect(offer.firstOnboarding).toBe(true);
      const grant = authService.confirmChallenge({
        sessionId: offer.sessionId,
        challengeCode: offer.challengeCode!,
        client: { clientId: 'desktop-admin-1', clientName: 'Admin Desktop', role: 'admin' },
      });
      adminBearer = (await authService.pair(grant)).credentials.sessionToken;
    });

    afterAll(async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    });

    async function pairBrowserSession(label = 'Living Room Browser') {
      const challengeRes = await fetch(`${origin}/api/web/auth/challenge`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'User-Agent': TEST_UA,
          'X-Haus-Client': '1',
          'Sec-Fetch-Site': 'same-origin',
        },
      });
      expect(challengeRes.status).toBe(201);
      const pairCookie = cookiePairFrom(extractSetCookies(challengeRes), 'haus_web_pair')!;
      const challenge = (await challengeRes.json()) as {
        pairingSessionId: string;
        firstOnboarding: boolean;
        csrfToken: string;
        challengeCode?: string;
      };
      expect(challenge.firstOnboarding).toBe(false);
      // Pairing code MUST NEVER be sent back to the unauthenticated browser!
      expect(challenge.challengeCode).toBeUndefined();

      const pendingRes = await fetch(`${origin}/api/auth/pairing-requests`, {
        headers: { Authorization: `Bearer ${adminBearer}` },
      });
      expect(pendingRes.status).toBe(200);
      const pendingBody = (await pendingRes.json()) as {
        requests: Array<{ sessionId: string; challengeCode: string }>;
      };
      const match = pendingBody.requests.find((r) => r.sessionId === challenge.pairingSessionId);
      expect(match).toBeDefined();

      const completeRes = await fetch(`${origin}/api/web/auth/complete`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'User-Agent': TEST_UA,
          'X-Haus-Client': '1',
          'X-Haus-Csrf': challenge.csrfToken,
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
          Cookie: pairCookie,
        },
        body: JSON.stringify({
          pairingSessionId: challenge.pairingSessionId,
          challengeCode: match!.challengeCode,
          clientName: label,
        }),
      });
      expect(completeRes.status).toBe(200);
      const sessionCookie = cookiePairFrom(extractSetCookies(completeRes), 'haus_web_session')!;
      const body = (await completeRes.json()) as {
        session: { sessionId: string; clientId: string; clientName: string; clientRole: string };
        csrfToken: string;
      };
      return { sessionCookie, csrfToken: body.csrfToken, session: body.session };
    }

    it('enforces same-origin, Fetch Metadata, X-Haus-Client, CSRF, UA binding, and silent rotation', async () => {
      const paired = await pairBrowserSession('Safari Mac');
      expect(paired.session.clientId.startsWith('web-')).toBe(true);
      expect(paired.session.clientName).toBe('Safari Mac');

      // 1. Authenticated GET works with cookie + X-Haus-Client
      expect(
        (await fetch(`${origin}/api/devices`, { headers: browserHeaders(origin, { Origin: undefined, Cookie: paired.sessionCookie }) })).status,
      ).toBe(200);

      // 2. Missing X-Haus-Client on non-media GET blocked
      expect(
        (await fetch(`${origin}/api/devices`, { headers: { Cookie: paired.sessionCookie, 'User-Agent': TEST_UA } })).status,
      ).toBe(403);

      // 3. Cross-site Fetch Metadata blocked
      expect(
        (await fetch(`${origin}/api/devices`, {
          headers: browserHeaders(origin, { Origin: undefined, Cookie: paired.sessionCookie, 'Sec-Fetch-Site': 'cross-site' }),
        })).status,
      ).toBe(403);

      // 4. User-Agent mismatch rejected
      expect(
        (await fetch(`${origin}/api/devices`, {
          headers: browserHeaders(origin, { Origin: undefined, Cookie: paired.sessionCookie, 'User-Agent': 'DifferentBrowser/9.0' }),
        })).status,
      ).toBe(401);

      const prefPatchBody = JSON.stringify({ baseRevision: '0', patch: { autoGroupLights: false } });
      // 5. Mutation without CSRF rejected
      expect(
        (await fetch(`${origin}/api/preferences`, {
          method: 'PATCH',
          headers: browserHeaders(origin, { Cookie: paired.sessionCookie, 'Content-Type': 'application/json' }),
          body: prefPatchBody,
        })).status,
      ).toBe(403);

      // 6. Mutation with cross-origin Origin rejected
      expect(
        (await fetch(`${origin}/api/preferences`, {
          method: 'PATCH',
          headers: browserHeaders('https://evil.example', {
            Cookie: paired.sessionCookie,
            'X-Haus-Csrf': paired.csrfToken,
            'Content-Type': 'application/json',
          }),
          body: prefPatchBody,
        })).status,
      ).toBe(403);

      // 7. Valid mutation with CSRF + same-origin succeeds
      const prefsRead = await fetch(`${origin}/api/preferences`, {
        headers: browserHeaders(origin, { Origin: undefined, Cookie: paired.sessionCookie }),
      });
      const prefsBody = (await prefsRead.json()) as { revision: string };
      expect(
        (await fetch(`${origin}/api/preferences`, {
          method: 'PATCH',
          headers: browserHeaders(origin, {
            Cookie: paired.sessionCookie,
            'X-Haus-Csrf': paired.csrfToken,
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({ baseRevision: prefsBody.revision, patch: { autoGroupLights: false } }),
        })).status,
      ).toBe(200);

      // 8. Silent cookie & CSRF rotation invalidates previous cookie and previous CSRF token
      const refreshRes = await fetch(`${origin}/api/web/auth/refresh`, {
        method: 'POST',
        headers: browserHeaders(origin, { Cookie: paired.sessionCookie, 'X-Haus-Csrf': paired.csrfToken }),
      });
      expect(refreshRes.status).toBe(200);
      const rotatedCookie = cookiePairFrom(extractSetCookies(refreshRes), 'haus_web_session')!;
      const rotatedBody = (await refreshRes.json()) as { csrfToken: string };
      expect(rotatedCookie).not.toBe(paired.sessionCookie);
      expect(rotatedBody.csrfToken).not.toBe(paired.csrfToken);

      expect(
        (await fetch(`${origin}/api/devices`, {
          headers: browserHeaders(origin, { Origin: undefined, Cookie: paired.sessionCookie }),
        })).status,
      ).toBe(401);
      expect(
        (await fetch(`${origin}/api/devices`, {
          headers: browserHeaders(origin, { Origin: undefined, Cookie: rotatedCookie }),
        })).status,
      ).toBe(200);
    });

    it('protects /api/live against CSWSH, enforces single-use tickets, and kills WS on revocation', async () => {
      const paired = await pairBrowserSession('Live WS Browser');

      const ticketRes = await fetch(`${origin}/api/web/auth/live-ticket`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: paired.sessionCookie,
          'User-Agent': TEST_UA,
          'X-Haus-Client': '1',
          'X-Haus-Csrf': paired.csrfToken,
        },
      });
      expect(ticketRes.status).toBe(200);
      const { ticket } = (await ticketRes.json()) as { ticket: string };

      // Cross-origin WebSocket upgrade MUST be rejected even with cookie + ticket.
      await expect(
        new Promise<void>((resolve, reject) => {
          const evilWs = new WebSocket(wsUrl, ['haus-web-live', `ticket.${ticket}`], {
            headers: {
              Origin: 'https://evil.example',
              Cookie: paired.sessionCookie,
              'User-Agent': TEST_UA,
            },
          });
          evilWs.on('open', () => {
            evilWs.terminate();
            reject(new Error('Cross-origin WS must not open'));
          });
          evilWs.on('error', () => resolve());
        }),
      ).resolves.toBeUndefined();

      // Same-origin WS upgrade with cookie + single-use ticket succeeds and echoes ONLY haus-web-live.
      const ws = new WebSocket(wsUrl, ['haus-web-live', `ticket.${ticket}`], {
        headers: {
          Origin: origin,
          Cookie: paired.sessionCookie,
          'User-Agent': TEST_UA,
        },
      });
      const firstMessage = await new Promise<string>((resolve, reject) => {
        ws.once('error', reject);
        ws.once('message', (data) => resolve(String(data)));
      });
      expect(ws.protocol).toBe('haus-web-live');
      expect(JSON.parse(firstMessage)).toMatchObject({ protocol: 1, connected: true });

      // Replaying the consumed single-use ticket MUST fail.
      await expect(
        new Promise<void>((resolve, reject) => {
          const replayWs = new WebSocket(wsUrl, ['haus-web-live', `ticket.${ticket}`], {
            headers: {
              Origin: origin,
              Cookie: paired.sessionCookie,
              'User-Agent': TEST_UA,
            },
          });
          replayWs.on('open', () => {
            replayWs.terminate();
            reject(new Error('Replayed ticket must not open'));
          });
          replayWs.on('error', () => resolve());
        }),
      ).resolves.toBeUndefined();

      // Admin revoking the browser client immediately disconnects the live WebSocket with code 4001.
      const closed = new Promise<number>((resolve) => {
        ws.once('close', (code) => resolve(code));
      });
      await authService.revokeClient(paired.session.clientId);
      expect(await closed).toBe(4001);

      const postRevoke = await fetch(`${origin}/api/devices`, {
        headers: { Cookie: paired.sessionCookie, 'User-Agent': TEST_UA, 'X-Haus-Client': '1' },
      });
      expect(postRevoke.status).toBe(401);
    });

    it('cancels pending pairing cleanly and blocks TLS-only sessions over plain HTTP', async () => {
      const challengeRes = await fetch(`${origin}/api/web/auth/challenge`, {
        method: 'POST',
        headers: { Origin: origin, 'User-Agent': TEST_UA, 'X-Haus-Client': '1' },
      });
      const pairCookie = cookiePairFrom(extractSetCookies(challengeRes), 'haus_web_pair')!;
      const challenge = (await challengeRes.json()) as {
        pairingSessionId: string;
        csrfToken: string;
      };

      const cancelRes = await fetch(`${origin}/api/web/auth/cancel`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'User-Agent': TEST_UA,
          'X-Haus-Client': '1',
          'X-Haus-Csrf': challenge.csrfToken,
          Cookie: pairCookie,
        },
      });
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({ cancelled: true });

      const pendingRes = await fetch(`${origin}/api/auth/pairing-requests`, {
        headers: { Authorization: `Bearer ${adminBearer}` },
      });
      const pendingBody = (await pendingRes.json()) as {
        requests: Array<{ sessionId: string }>;
      };
      expect(pendingBody.requests.some((r) => r.sessionId === challenge.pairingSessionId)).toBe(
        false,
      );

      // Wrong pairing code MUST fail with 401 and invalidate the pairing binding.
      const wrongChallenge = await fetch(`${origin}/api/web/auth/challenge`, {
        method: 'POST',
        headers: { Origin: origin, 'User-Agent': TEST_UA, 'X-Haus-Client': '1' },
      });
      const wrongCookie = cookiePairFrom(extractSetCookies(wrongChallenge), 'haus_web_pair')!;
      const wrongBody = (await wrongChallenge.json()) as {
        pairingSessionId: string;
        csrfToken: string;
      };
      const badComplete = await fetch(`${origin}/api/web/auth/complete`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'User-Agent': TEST_UA,
          'X-Haus-Client': '1',
          'X-Haus-Csrf': wrongBody.csrfToken,
          'Content-Type': 'application/json',
          Cookie: wrongCookie,
        },
        body: JSON.stringify({
          pairingSessionId: wrongBody.pairingSessionId,
          challengeCode: 'WRONG999',
        }),
      });
      expect(badComplete.status).toBe(401);

      // TLS-bound session (web-tls-*) MUST NEVER be accepted over plain HTTP (downgrade immunity).
      const tlsOffer = authService.createChallenge();
      const tlsGrant = authService.confirmChallenge({
        sessionId: tlsOffer.sessionId,
        challengeCode: tlsOffer.challengeCode,
        client: { clientId: 'web-tls-downgrade-test', clientName: 'HTTPS Browser', role: 'admin' },
      });
      const tlsPaired = await authService.pair(tlsGrant);
      const downgraded = await fetch(`${origin}/api/devices`, {
        headers: {
          Cookie: `haus_web_session=${tlsPaired.credentials.sessionId}.${tlsPaired.credentials.sessionToken}`,
          'User-Agent': TEST_UA,
          'X-Haus-Client': '1',
        },
      });
      expect(downgraded.status).toBe(401);
    });
  });
});
