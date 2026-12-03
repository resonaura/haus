/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { validateSessionCredentials, type ClientSessionCredentials } from '@haus/core/auth';
import type { ConnectionSecurity, HubTransportTrust } from '@haus/core/protocol';
import { SecureHttpClient, type HttpFetch, type SecureHttpTrust } from '@haus/ipc/http';
import { isLoopbackHttpUrl } from '../../../shared/security';

export interface HubSessionMigration {
  readonly credentials: ClientSessionCredentials;
  readonly result: 'upgraded' | 'unavailable' | 'deferred' | 'already-secure';
}

function proofMatchesSession(value: unknown, credentials: ClientSessionCredentials): boolean {
  if (!value || typeof value !== 'object') return false;
  return (['sessionId', 'hubId', 'homeId', 'clientId', 'clientRole'] as const)
    .every((key) => key in value && Reflect.get(value, key) === credentials[key]);
}

function isUnauthenticatedIdentityHint(input: string | URL | Request, init: RequestInit | undefined, url: URL): boolean {
  const request = input instanceof Request ? input : undefined;
  const headers = new Headers(request?.headers);
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  const hasBody = init?.body != null || (init?.body === undefined && Boolean(request?.body));
  return method === 'GET' && !hasBody && url.pathname === '/api/auth/identity' && !url.search &&
    !url.hash && !url.username && !url.password && !headers.has('authorization') && !headers.has('cookie');
}

/** One transport owns control traffic; upgrading never starts or replays media or device actions. */
export class HubSessionChannel {
  private trust?: HubTransportTrust;
  private client?: SecureHttpClient;
  private readonly initialClients = new Map<string, SecureHttpClient>();
  constructor(private readonly fallback: HttpFetch,
    private readonly createClient: (trust: SecureHttpTrust) => SecureHttpClient = (trust) => new SecureHttpClient(trust)) {}

  get security(): ConnectionSecurity | undefined { return this.client?.security; }

  useTrust(trust?: HubTransportTrust): void {
    if (this.client && JSON.stringify(this.trust) === JSON.stringify(trust)) return;
    this.client?.close();
    this.client = undefined;
    this.trust = trust;
    if (trust) this.client = this.createClient({ origin: trust.origin, expectedFingerprint256: trust.peerFingerprint256 });
  }

  readonly fetch: HttpFetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.username || url.password)
      return Promise.reject(new Error('hub_url_userinfo_rejected'));
    if (url.protocol === 'http:' && !isLoopbackHttpUrl(url.origin) &&
      !isUnauthenticatedIdentityHint(input, init, url))
      return Promise.reject(new Error('hub_cleartext_credentials_rejected'));
    if (this.trust) {
      if (url.origin !== this.trust.origin || !this.client) return Promise.reject(new Error('hub_security_downgrade_rejected'));
      return this.client.fetch(input, init);
    }
    if (url.protocol === 'https:') {
      // Even before a persisted pin, HTTPS requests require verified hybrid TLS and normal CA trust.
      let client = this.initialClients.get(url.origin);
      if (!client) {
        if (this.initialClients.size >= 8) return Promise.reject(new Error('secure_hub_origin_limit'));
        client = this.createClient({ origin: url.origin }); this.initialClients.set(url.origin, client);
      }
      return client.fetch(input, init);
    }
    return this.fallback(input, init);
  };

  async upgrade(credentials: ClientSessionCredentials, save: (next: ClientSessionCredentials) => Promise<void>): Promise<HubSessionMigration> {
    if (credentials.transportTrust) {
      this.useTrust(credentials.transportTrust);
      return { credentials, result: 'already-secure' };
    }
    let candidate: SecureHttpClient | undefined;
    try {
      // This response is only a hint. It cannot authorize a new CA, fingerprint or host.
      const discovery = await this.fetch(`${credentials.hubUrl.replace(/\/+$/, '')}/api/auth/identity`, { signal: AbortSignal.timeout(2500) });
      if (!discovery.ok) return { credentials, result: 'unavailable' };
      const body: unknown = await discovery.json();
      if (!body || typeof body !== 'object' || !('securityUpgrade' in body) || !body.securityUpgrade || typeof body.securityUpgrade !== 'object')
        return { credentials, result: 'unavailable' };
      const offer = body.securityUpgrade;
      if (!('version' in offer) || offer.version !== 1 || !('httpsPort' in offer) || typeof offer.httpsPort !== 'number' ||
        !Number.isInteger(offer.httpsPort) || offer.httpsPort < 1 || offer.httpsPort > 65535) throw new Error('invalid_upgrade_hint');
      const url = new URL(credentials.hubUrl);
      url.protocol = 'https:'; url.port = String(offer.httpsPort); url.pathname = '/'; url.search = ''; url.hash = '';
      candidate = this.createClient({ origin: url.origin });
      const response = await candidate.fetch(`${url.origin}/api/auth/resume`, {
        method: 'POST', headers: { authorization: `Bearer ${credentials.sessionToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: credentials.sessionId }), signal: AbortSignal.timeout(5000),
      });
      let authenticatedCredentials = credentials;
      if (response.ok) {
        const proof: unknown = await response.json();
        if (!proof || typeof proof !== 'object' || !('status' in proof) || proof.status !== 'active' ||
          !('session' in proof) || !proofMatchesSession(proof.session, credentials))
          throw new Error('upgrade_session_rejected');
      } else {
        const rejection: unknown = await response.json().catch(() => ({}));
        if (response.status !== 401 || !rejection || typeof rejection !== 'object' ||
          !('error' in rejection) || rejection.error !== 'session_expired' || !credentials.refreshToken)
          throw new Error('upgrade_session_rejected');
        const refreshed = await candidate.fetch(`${url.origin}/api/auth/refresh`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: credentials.sessionId, refreshToken: credentials.refreshToken }),
          signal: AbortSignal.timeout(5000),
        });
        const result: unknown = await refreshed.json();
        const renewed = result && typeof result === 'object' && 'credentials' in result
          ? validateSessionCredentials(result.credentials) : null;
        if (!refreshed.ok || !result || typeof result !== 'object' || !('status' in result) ||
          result.status !== 'renewed' || !renewed || !proofMatchesSession(renewed, credentials))
          throw new Error('upgrade_refresh_rejected');
        authenticatedCredentials = renewed;
      }
      const security = candidate.security;
      if (!security || !security.certificateAuthenticated || security.keyEstablishment !== 'hybrid' || security.resumed || !security.peerFingerprint256)
        throw new Error('upgrade_security_unverified');
      const next: ClientSessionCredentials = { ...authenticatedCredentials, hubUrl: url.origin,
        ...(credentials.clusterUrls ? { clusterUrls: credentials.clusterUrls } : {}), transportTrust: {
        version: 1, policy: 'hybrid-required', origin: url.origin,
        peerFingerprint256: security.peerFingerprint256, verifiedAt: Date.now(),
      } };
      // Commit trust before switching the active transport. Failed saves leave the old channel intact.
      await save(next);
      this.client?.close(); this.client = candidate; candidate = undefined; this.trust = next.transportTrust;
      return { credentials: next, result: 'upgraded' };
    } catch {
      return { credentials, result: 'deferred' };
    } finally { candidate?.close(); }
  }

  close(): void {
    this.client?.close(); this.client = undefined;
    for (const client of this.initialClients.values()) client.close();
    this.initialClients.clear();
  }
}
