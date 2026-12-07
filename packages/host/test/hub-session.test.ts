/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { describe, expect, it, vi } from 'vitest';
import { DesktopHubSessionManager, type HubSessionEvent } from '../src/hub-session.js';
import type { ClientSessionCredentials } from '@haus/core/auth';
import type { PairingGrant } from '@haus/core/pairing';
import type { HttpFetch } from '@haus/ipc/http';
import { HubSessionChannel } from '../src/hub/security/channel.js';

describe('DesktopHubSessionManager', () => {
  const hubUrl = 'http://127.0.0.1:8443';
  const secretSessionToken = 'secret-session-token-desktop-999';
  const secretRefreshToken = 'secret-refresh-token-desktop-888';

  const testGrant: PairingGrant = {
    grantId: 'grant-desktop-1',
    hubId: 'hub-desktop-1',
    homeId: 'home-oak-1',
    clientId: 'client-mac-app',
    clientRole: 'admin',
    clientName: 'My Mac',
    issuedAt: 1_000_000,
    expiresAt: 2_000_000,
    revoked: false,
  };

  const initialCreds: ClientSessionCredentials = {
    hubUrl,
    sessionId: 'sess-desktop-1',
    sessionToken: secretSessionToken,
    refreshToken: secretRefreshToken,
    hubId: 'hub-desktop-1',
    homeId: 'home-oak-1',
    clientId: 'client-mac-app',
    clientName: 'My Mac',
    clientRole: 'admin',
    expiresAt: 5_000_000,
  };

  function createFixture(initialStoreCreds: ClientSessionCredentials | null = null) {
    let savedCreds: ClientSessionCredentials | null = initialStoreCreds;
    const events: HubSessionEvent[] = [];

    const store = {
      assertAvailable: vi.fn(),
      loadHubSession: vi.fn(async () => savedCreds),
      saveHubSession: vi.fn(async (creds: ClientSessionCredentials) => {
        savedCreds = creds;
      }),
      clearHubSession: vi.fn(async () => {
        savedCreds = null;
      }),
    };

    return {
      store,
      events,
      getSavedCreds: () => savedCreds,
    };
  }

  it('onboards with Hub, stores credentials securely, and emits safe session view', async () => {
    const fixture = createFixture();

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(`${hubUrl}/api/auth/pair`);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          session: {
            sessionId: 'sess-desktop-1',
            hubId: 'hub-desktop-1',
            homeId: 'home-oak-1',
            clientId: 'client-mac-app',
            clientRole: 'admin',
            clientName: 'My Mac',
            issuedAt: 1_000_000,
            expiresAt: 5_000_000,
            state: 'active',
          },
          credentials: initialCreds,
        }),
      } as Response;
    });

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch as typeof fetch,
      now: () => 1_000_000,
    });

    const view = await manager.onboard(hubUrl, testGrant);
    expect(view.sessionId).toBe('sess-desktop-1');
    expect(view.state).toBe('active');
    expect(manager.status).toBe('connected');
    expect(fixture.getSavedCreds()).toEqual(initialCreds);

    // Verify token redaction in emitted events
    const serializedEvents = JSON.stringify(fixture.events);
    expect(serializedEvents).not.toContain(secretSessionToken);
    expect(serializedEvents).not.toContain(secretRefreshToken);
  });

  it('blocks pairing over remote cleartext before sending the grant', async () => {
    const fixture = createFixture();
    const externalHubUrl = 'http://192.168.5.117:8790';
    const mockFetch = vi.fn(async () => Response.json({}));
    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch,
      now: () => 1_000_000,
    });

    await expect(manager.onboard(externalHubUrl, testGrant)).rejects.toThrow(
      'hub_cleartext_credentials_rejected',
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(fixture.getSavedCreds()).toBeNull();
  });

  it('keeps a saved remote session but sends no bearer until hybrid TLS verifies', async () => {
    const fixture = createFixture({ ...initialCreds, hubUrl: 'http://192.168.5.117:8790' });
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push({ url: request.url, authorization: request.headers.get('authorization') });
      return Response.json({ hubId: 'hub-desktop-1' });
    });
    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn,
      now: () => 1_000_000,
    });

    await expect(manager.resume()).resolves.toBeNull();
    expect(requests).toEqual([
      { url: 'http://192.168.5.117:8790/api/auth/identity', authorization: null },
    ]);
    expect(manager.status).toBe('disconnected');
    expect(fixture.getSavedCreds()).toMatchObject({
      hubId: 'hub-desktop-1',
      sessionToken: secretSessionToken,
    });
    expect(fixture.events.at(-1)).toMatchObject({
      error: 'hybrid_transport_required',
      securityState: 'legacy-restricted',
      securityMigration: 'unavailable',
    });
    manager.closeTransport();
  });

  it.each([200, 503])(
    'attempts to revoke after a failed credential write (HTTP %i)',
    async (status) => {
      const fixture = createFixture();
      fixture.store.saveHubSession.mockRejectedValueOnce(
        new Error('Credential storage unavailable'),
      );
      const fetchFn = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          Response.json({
            session: { sessionId: initialCreds.sessionId },
            credentials: initialCreds,
          }),
        )
        .mockResolvedValueOnce(new Response(null, { status }));
      const manager = new DesktopHubSessionManager({
        store: fixture.store,
        emit: fixture.events.push.bind(fixture.events),
        fetchFn,
        now: () => 1_000_000,
      });

      await expect(manager.onboard(hubUrl, testGrant)).rejects.toThrow(
        status === 200
          ? 'could not be saved in the system credential store'
          : 'could not be saved or closed',
      );
      expect(fetchFn).toHaveBeenNthCalledWith(2, `${hubUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { authorization: `Bearer ${secretSessionToken}` },
      });
      expect(manager.status).toBe('disconnected');
      expect(manager.bearer()).toBeNull();
    },
  );

  it('resumes active session on app startup', async () => {
    const fixture = createFixture(initialCreds);

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(`${hubUrl}/api/auth/resume`);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'active',
          session: {
            sessionId: 'sess-desktop-1',
            hubId: 'hub-desktop-1',
            homeId: 'home-oak-1',
            clientId: 'client-mac-app',
            clientRole: 'admin',
            clientName: 'My Mac',
            issuedAt: 1_000_000,
            expiresAt: 5_000_000,
            state: 'active',
          },
        }),
      } as Response;
    });

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch as typeof fetch,
      now: () => 1_500_000,
    });

    const session = await manager.resume();
    expect(session).not.toBeNull();
    expect(session?.sessionId).toBe('sess-desktop-1');
    expect(manager.status).toBe('connected');

    const lastEvent = fixture.events[fixture.events.length - 1];
    expect(lastEvent.status).toBe('connected');
    expect(lastEvent.session?.sessionId).toBe('sess-desktop-1');
    expect(JSON.stringify(fixture.events)).not.toContain(secretSessionToken);
  });

  it('retries a transient network failure while verifying a saved session', async () => {
    const fixture = createFixture(initialCreds);
    let attempts = 0;
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/api/auth/identity')) return new Response('{}', { status: 200 });
      attempts += 1;
      if (attempts === 1) throw new TypeError('fetch failed');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'active',
          session: {
            sessionId: 'sess-desktop-1',
            hubId: 'hub-desktop-1',
            homeId: 'home-oak-1',
            clientId: 'client-mac-app',
            clientRole: 'admin',
            clientName: 'My Mac',
            issuedAt: 1_000_000,
            expiresAt: 5_000_000,
            state: 'active',
          },
        }),
      } as Response;
    });

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch as typeof fetch,
      now: () => 1_500_000,
    });

    await expect(manager.resume()).resolves.toMatchObject({ sessionId: 'sess-desktop-1' });
    expect(attempts).toBe(2);
    expect(manager.status).toBe('connected');
  });

  it('handles session revocation from Hub by clearing secure store and marking reauth-required', async () => {
    const fixture = createFixture(initialCreds);

    const mockFetch = vi.fn(
      async () =>
        ({
          ok: false,
          status: 401,
          json: async () => ({ error: 'session_revoked' }),
        }) as Response,
    );

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch as typeof fetch,
      now: () => 1_500_000,
    });

    const session = await manager.resume();
    expect(session).toBeNull();
    expect(manager.status).toBe('reauth-required');
    expect(fixture.getSavedCreds()).toBeNull(); // Store cleared!
    expect(fixture.store.clearHubSession).toHaveBeenCalled();

    const lastEvent = fixture.events[fixture.events.length - 1];
    expect(lastEvent.status).toBe('reauth-required');
    expect(lastEvent.error).toBe('session_revoked');
    expect(JSON.stringify(fixture.events)).not.toContain(secretSessionToken);
  });

  it('survives network disconnect and reconnects once connectivity is restored', async () => {
    const fixture = createFixture(initialCreds);
    let isOffline = true;

    const mockFetch = vi.fn(async () => {
      if (isOffline) {
        throw new Error('fetch failed: network offline');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'active',
          session: {
            sessionId: 'sess-desktop-1',
            hubId: 'hub-desktop-1',
            homeId: 'home-oak-1',
            clientId: 'client-mac-app',
            clientRole: 'admin',
            clientName: 'My Mac',
            issuedAt: 1_000_000,
            expiresAt: 5_000_000,
            state: 'active',
          },
        }),
      } as Response;
    });

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch as typeof fetch,
      now: () => 1_500_000,
    });

    // 1. Initial attempt fails due to network outage
    const offlineResult = await manager.resume();
    expect(offlineResult).toBeNull();
    expect(manager.status).toBe('disconnected');
    expect(fixture.getSavedCreds()).not.toBeNull(); // Credentials preserved in store

    // 2. Connectivity restored
    isOffline = false;
    const reconnected = await manager.reconnect();
    expect(reconnected).toBe(true);
    expect(manager.status).toBe('connected');
    expect(manager.getSession()?.sessionId).toBe('sess-desktop-1');
  });

  it('automatically refreshes an expired session using the refresh token', async () => {
    const reachedHubUrl = 'https://192.168.5.117:9443';
    const transportTrust = {
      version: 1 as const,
      policy: 'hybrid-required' as const,
      origin: reachedHubUrl,
      peerFingerprint256: 'EE:'.repeat(31) + 'EE',
      verifiedAt: 1_000_000,
    };
    const expiredCreds: ClientSessionCredentials = {
      ...initialCreds,
      hubUrl: reachedHubUrl,
      expiresAt: 1_000_000,
      transportTrust,
    };
    const fixture = createFixture(expiredCreds);

    const renewedToken = 'new-session-token-777';
    const renewedRefresh = 'new-refresh-token-666';

    const mockFetch: HttpFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(`${reachedHubUrl}/api/auth/refresh`);
      return Response.json({
        status: 'renewed',
        credentials: {
          ...expiredCreds,
          sessionToken: renewedToken,
          refreshToken: renewedRefresh,
          expiresAt: 6_000_000,
        },
      });
    });
    const fallback: HttpFetch = vi.fn(async () => {
      throw new Error('unexpected_cleartext_request');
    });
    const channel = new HubSessionChannel(fallback, () => ({ fetch: mockFetch, close: vi.fn() }));

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      channel,
      now: () => 1_500_000, // Now is past 1_000_000
    });

    const session = await manager.resume();
    expect(session).not.toBeNull();
    expect(session?.state).toBe('active');
    expect(manager.status).toBe('connected');
    expect(fixture.getSavedCreds()?.sessionToken).toBe(renewedToken);
    expect(fixture.getSavedCreds()?.refreshToken).toBe(renewedRefresh);
    expect(fixture.getSavedCreds()?.hubUrl).toBe(reachedHubUrl);
    expect(fixture.getSavedCreds()?.transportTrust).toEqual(transportTrust);
    expect(manager.bearer()?.url).toBe(reachedHubUrl);

    // Verify token redaction
    const serializedEvents = JSON.stringify(fixture.events);
    expect(serializedEvents).not.toContain(renewedToken);
    expect(serializedEvents).not.toContain(renewedRefresh);
    manager.closeTransport();
  });

  it('logs out and revokes credentials locally and remotely', async () => {
    const fixture = createFixture(initialCreds);

    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/api/auth/resume')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'active',
            session: {
              sessionId: 'sess-desktop-1',
              hubId: 'hub-desktop-1',
              homeId: 'home-oak-1',
              clientId: 'client-mac-app',
              clientRole: 'admin',
              clientName: 'My Mac',
              issuedAt: 1_000_000,
              expiresAt: 5_000_000,
              state: 'active',
            },
          }),
        } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: 'logged_out' }),
      } as Response;
    });

    const manager = new DesktopHubSessionManager({
      store: fixture.store,
      emit: fixture.events.push.bind(fixture.events),
      fetchFn: mockFetch as typeof fetch,
      now: () => 1_500_000,
    });

    // Populate credentials
    await manager.resume();
    expect(manager.status).toBe('connected');

    await manager.logout();
    expect(mockFetch).toHaveBeenCalled();
    expect(fixture.getSavedCreds()).toBeNull();
    expect(manager.status).toBe('disconnected');
    expect(manager.getSession()).toBeNull();

    const lastEvent = fixture.events[fixture.events.length - 1];
    expect(lastEvent.status).toBe('disconnected');
    expect(lastEvent.session).toBeNull();
  });
});
