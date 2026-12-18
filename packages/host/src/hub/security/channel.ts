/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { validateSessionCredentials, type ClientSessionCredentials } from '@haus/core/auth';
import {
  HYBRID_TLS_GROUP,
  validHubTransportTrust,
  type ConnectionSecurity,
  type HubTransportTrust,
} from '@haus/core/protocol';
import { SecureHttpClient, type HttpFetch, type SecureHttpTrust } from '@haus/ipc/http';
import { openEmbedded, EmbeddedTransport } from './embedded.js';
import { isLoopbackHttpUrl } from '@haus/core/hub';

export interface HubPairingRoute {
  readonly baseUrl: string;
  readonly hubId: string;
  readonly homeId: string;
  readonly hubName?: string;
  readonly transportTrust?: HubTransportTrust;
}

export interface HubSessionMigration {
  readonly credentials: ClientSessionCredentials;
  readonly result: 'upgraded' | 'unavailable' | 'deferred' | 'already-secure';
}

interface HubIdentityEnvelope extends HubPairingRoute {
  readonly securityUpgrade?: unknown;
}

interface HubSecureClient {
  readonly security?: ConnectionSecurity;
  readonly fetch: HttpFetch;
  close(): void;
}

async function loadIdentity(fetchFn: HttpFetch, baseUrl: string): Promise<HubIdentityEnvelope> {
  const response = await fetchFn(`${baseUrl}/api/auth/identity`, {
    signal: AbortSignal.timeout(10000),
  });
  const body: unknown = await response.json().catch(() => ({}));
  const hub =
    body && typeof body === 'object' && 'hub' in body ? Reflect.get(body, 'hub') : undefined;
  if (
    !response.ok ||
    !hub ||
    typeof hub !== 'object' ||
    !('hubId' in hub) ||
    !('homeId' in hub) ||
    typeof hub.hubId !== 'string' ||
    !hub.hubId ||
    typeof hub.homeId !== 'string' ||
    !hub.homeId
  )
    throw new Error('That address is not a Haus Hub.');
  return {
    baseUrl,
    hubId: hub.hubId,
    homeId: hub.homeId,
    ...('name' in hub && typeof hub.name === 'string' && hub.name ? { hubName: hub.name } : {}),
    ...(body && typeof body === 'object' && 'securityUpgrade' in body
      ? { securityUpgrade: Reflect.get(body, 'securityUpgrade') }
      : {}),
  };
}

function matchesIdentity(left: HubIdentityEnvelope, right: HubIdentityEnvelope): boolean {
  return left.hubId === right.hubId && left.homeId === right.homeId;
}

function securityTrust(client: HubSecureClient, origin: string): HubTransportTrust {
  const security = client.security;
  if (
    !security ||
    security.protocol !== 'TLSv1.3' ||
    !security.certificateAuthenticated ||
    security.keyEstablishment !== 'hybrid' ||
    security.negotiatedGroup !== HYBRID_TLS_GROUP ||
    !security.negotiatedGroupEvidence ||
    security.resumed ||
    !security.peerFingerprint256
  )
    throw new Error('connection_security_profile_rejected');
  const trust: HubTransportTrust = {
    version: 1,
    policy: 'hybrid-required',
    origin,
    peerFingerprint256: security.peerFingerprint256,
    verifiedAt: Date.now(),
  };
  if (!validHubTransportTrust(trust)) throw new Error('connection_security_profile_rejected');
  return trust;
}

function proofMatchesSession(value: unknown, credentials: ClientSessionCredentials): boolean {
  if (!value || typeof value !== 'object') return false;
  return (['sessionId', 'hubId', 'homeId', 'clientId', 'clientRole'] as const).every(
    (key) => key in value && Reflect.get(value, key) === credentials[key],
  );
}

function isUnauthenticatedIdentityHint(
  input: string | URL | Request,
  init: RequestInit | undefined,
  url: URL,
): boolean {
  const request = input instanceof Request ? input : undefined;
  const headers = new Headers(request?.headers);
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  const hasBody = init?.body != null || (init?.body === undefined && Boolean(request?.body));
  return (
    method === 'GET' &&
    !hasBody &&
    url.pathname === '/api/auth/identity' &&
    !url.search &&
    !url.hash &&
    !url.username &&
    !url.password &&
    !headers.has('authorization') &&
    !headers.has('cookie')
  );
}

/** One transport owns control traffic; upgrading never starts or replays media or device actions. */
export class HubSessionChannel {
  private trust?: HubTransportTrust;
  private client?: HubSecureClient;
  private readonly initialClients = new Map<string, HubSecureClient>();
  constructor(
    private readonly fallback: HttpFetch,
    private readonly createClient: (trust: SecureHttpTrust) => HubSecureClient = (trust) =>
      new SecureHttpClient(trust),
  ) {}

  get embedded() {
    return this.client instanceof EmbeddedTransport ? this.client : undefined;
  }

  async pinEmbedded(origin: string, pin: string) {
    if (this.trust) throw new Error('hub_security_downgrade_rejected');
    const previous = this.client;
    const { transport, hub } = await openEmbedded(origin, pin);
    if (this.client !== previous || this.trust) {
      transport.close();
      throw new Error('hub_security_state_changed');
    }
    this.useTrust(undefined);
    this.client = transport;
    return hub;
  }

  get security(): ConnectionSecurity | undefined {
    return this.client?.security;
  }

  useTrust(trust?: HubTransportTrust): void {
    if (this.client && !this.embedded && JSON.stringify(this.trust) === JSON.stringify(trust))
      return;
    this.client?.close();
    this.client = undefined;
    for (const client of this.initialClients.values()) client.close();
    this.initialClients.clear();
    this.trust = trust;
    if (trust)
      this.client = this.createClient({
        origin: trust.origin,
        expectedFingerprint256: trust.peerFingerprint256,
      });
  }

  /** Establishes the authenticated transport before any pairing code or grant is sent. */
  async preparePairing(baseUrl: string): Promise<HubPairingRoute> {
    const startingTrust = this.trust;
    const startingClient = this.client;
    const address = new URL(baseUrl);
    if (
      address.username ||
      address.password ||
      address.pathname !== '/' ||
      address.search ||
      address.hash
    )
      throw new Error('invalid_hub_pairing_address');
    const origin = address.origin;
    if (address.protocol === 'http:' && isLoopbackHttpUrl(origin)) {
      const identity = await loadIdentity(this.fallback, origin);
      if (this.trust !== startingTrust || this.client !== startingClient)
        throw new Error('hub_security_state_changed');
      this.useTrust(undefined);
      return {
        baseUrl: origin,
        hubId: identity.hubId,
        homeId: identity.homeId,
        ...(identity.hubName ? { hubName: identity.hubName } : {}),
      };
    }

    let hint: HubIdentityEnvelope | undefined;
    let secureOrigin = origin;
    if (address.protocol === 'http:') {
      // Discovery is deliberately unauthenticated and cannot authorize the secure endpoint.
      hint = await loadIdentity(this.fallback, origin);
      const offer = hint.securityUpgrade;
      if (
        !offer ||
        typeof offer !== 'object' ||
        !('version' in offer) ||
        offer.version !== 1 ||
        !('httpsPort' in offer) ||
        typeof offer.httpsPort !== 'number' ||
        !Number.isInteger(offer.httpsPort) ||
        offer.httpsPort < 1 ||
        offer.httpsPort > 65535 ||
        !('negotiatedGroupRequired' in offer) ||
        offer.negotiatedGroupRequired !== HYBRID_TLS_GROUP ||
        !('authentication' in offer) ||
        offer.authentication !== 'classical-certificate'
      )
        throw new Error('hub_secure_pairing_unavailable');
      address.protocol = 'https:';
      address.port = String(offer.httpsPort);
      secureOrigin = address.origin;
    } else if (address.protocol !== 'https:') {
      throw new Error('invalid_hub_pairing_address');
    }

    const existingTrust = startingTrust;
    const existingClient = startingClient;
    if (existingTrust?.origin === secureOrigin && existingClient) {
      const trusted = await loadIdentity(this.fetch, secureOrigin);
      if (this.trust !== existingTrust || this.client !== existingClient)
        throw new Error('hub_security_state_changed');
      if (hint && !matchesIdentity(hint, trusted))
        throw new Error('hub_identity_changed_during_upgrade');
      return {
        baseUrl: secureOrigin,
        hubId: trusted.hubId,
        homeId: trusted.homeId,
        ...(trusted.hubName ? { hubName: trusted.hubName } : {}),
        transportTrust: existingTrust,
      };
    }

    if (this.initialClients.size >= 8) throw new Error('secure_hub_origin_limit');
    const initial = this.createClient({ origin: secureOrigin });
    let pinned: HubSecureClient | undefined;
    let adopted = false;
    try {
      const verifiedIdentity = await loadIdentity(initial.fetch, secureOrigin);
      const trust = securityTrust(initial, secureOrigin);
      if (hint && !matchesIdentity(hint, verifiedIdentity))
        throw new Error('hub_identity_changed_during_upgrade');

      // Verify the exact transport that will be retained before replacing an active channel.
      pinned = this.createClient({
        origin: secureOrigin,
        expectedFingerprint256: trust.peerFingerprint256,
      });
      const pinnedIdentity = await loadIdentity(pinned.fetch, secureOrigin);
      const pinnedTrust = securityTrust(pinned, secureOrigin);
      if (
        !matchesIdentity(verifiedIdentity, pinnedIdentity) ||
        pinnedTrust.peerFingerprint256 !== trust.peerFingerprint256
      )
        throw new Error('hub_identity_changed_during_upgrade');

      if (this.trust !== startingTrust || this.client !== startingClient)
        throw new Error('hub_security_state_changed');

      this.client?.close();
      for (const client of this.initialClients.values()) client.close();
      this.initialClients.clear();
      this.trust = trust;
      this.client = pinned;
      adopted = true;
      return {
        baseUrl: secureOrigin,
        hubId: pinnedIdentity.hubId,
        homeId: pinnedIdentity.homeId,
        ...(pinnedIdentity.hubName ? { hubName: pinnedIdentity.hubName } : {}),
        transportTrust: trust,
      };
    } finally {
      initial.close();
      if (!adopted) pinned?.close();
    }
  }

  readonly fetch: HttpFetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.username || url.password) return Promise.reject(new Error('hub_url_userinfo_rejected'));
    if (
      url.protocol === 'http:' &&
      !isLoopbackHttpUrl(url.origin) &&
      !isUnauthenticatedIdentityHint(input, init, url)
    )
      return Promise.reject(new Error('hub_cleartext_credentials_rejected'));
    if (this.embedded) return this.embedded.fetch(input, init);
    if (this.trust) {
      if (url.origin !== this.trust.origin || !this.client)
        return Promise.reject(new Error('hub_security_downgrade_rejected'));
      return this.client.fetch(input, init);
    }
    if (url.protocol === 'https:') {
      // Even before a persisted pin, HTTPS requests require verified hybrid TLS and normal CA trust.
      let client = this.initialClients.get(url.origin);
      if (!client) {
        if (this.initialClients.size >= 8)
          return Promise.reject(new Error('secure_hub_origin_limit'));
        client = this.createClient({ origin: url.origin });
        this.initialClients.set(url.origin, client);
      }
      return client.fetch(input, init);
    }
    return this.fallback(input, init);
  };

  async upgrade(
    credentials: ClientSessionCredentials,
    save: (next: ClientSessionCredentials) => Promise<void>,
  ): Promise<HubSessionMigration> {
    if (credentials.transportTrust) {
      this.useTrust(credentials.transportTrust);
      return { credentials, result: 'already-secure' };
    }
    let candidate: HubSecureClient | undefined;
    try {
      // This response is only a hint. It cannot authorize a new CA, fingerprint or host.
      const discovery = await this.fetch(
        `${credentials.hubUrl.replace(/\/+$/, '')}/api/auth/identity`,
        { signal: AbortSignal.timeout(2500) },
      );
      if (!discovery.ok) return { credentials, result: 'unavailable' };
      const body: unknown = await discovery.json();
      if (
        !body ||
        typeof body !== 'object' ||
        !('securityUpgrade' in body) ||
        !body.securityUpgrade ||
        typeof body.securityUpgrade !== 'object'
      )
        return { credentials, result: 'unavailable' };
      const offer = body.securityUpgrade;
      if (
        !('version' in offer) ||
        offer.version !== 1 ||
        !('httpsPort' in offer) ||
        typeof offer.httpsPort !== 'number' ||
        !Number.isInteger(offer.httpsPort) ||
        offer.httpsPort < 1 ||
        offer.httpsPort > 65535
      )
        throw new Error('invalid_upgrade_hint');
      const url = new URL(credentials.hubUrl);
      url.protocol = 'https:';
      url.port = String(offer.httpsPort);
      url.pathname = '/';
      url.search = '';
      url.hash = '';
      candidate = this.createClient({ origin: url.origin });
      const response = await candidate.fetch(`${url.origin}/api/auth/resume`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credentials.sessionToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ sessionId: credentials.sessionId }),
        signal: AbortSignal.timeout(5000),
      });
      let authenticatedCredentials = credentials;
      if (response.ok) {
        const proof: unknown = await response.json();
        if (
          !proof ||
          typeof proof !== 'object' ||
          !('status' in proof) ||
          proof.status !== 'active' ||
          !('session' in proof) ||
          !proofMatchesSession(proof.session, credentials)
        )
          throw new Error('upgrade_session_rejected');
      } else {
        const rejection: unknown = await response.json().catch(() => ({}));
        if (
          response.status !== 401 ||
          !rejection ||
          typeof rejection !== 'object' ||
          !('error' in rejection) ||
          rejection.error !== 'session_expired' ||
          !credentials.refreshToken
        )
          throw new Error('upgrade_session_rejected');
        const refreshed = await candidate.fetch(`${url.origin}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId: credentials.sessionId,
            refreshToken: credentials.refreshToken,
          }),
          signal: AbortSignal.timeout(5000),
        });
        const result: unknown = await refreshed.json();
        const renewed =
          result && typeof result === 'object' && 'credentials' in result
            ? validateSessionCredentials(result.credentials)
            : null;
        if (
          !refreshed.ok ||
          !result ||
          typeof result !== 'object' ||
          !('status' in result) ||
          result.status !== 'renewed' ||
          !renewed ||
          !proofMatchesSession(renewed, credentials)
        )
          throw new Error('upgrade_refresh_rejected');
        authenticatedCredentials = renewed;
      }
      const security = candidate.security;
      if (
        !security ||
        security.protocol !== 'TLSv1.3' ||
        !security.certificateAuthenticated ||
        security.keyEstablishment !== 'hybrid' ||
        security.negotiatedGroup !== HYBRID_TLS_GROUP ||
        !security.negotiatedGroupEvidence ||
        security.resumed ||
        !security.peerFingerprint256
      )
        throw new Error('upgrade_security_unverified');
      const next: ClientSessionCredentials = {
        ...authenticatedCredentials,
        hubUrl: url.origin,
        ...(credentials.clusterUrls ? { clusterUrls: credentials.clusterUrls } : {}),
        transportTrust: {
          version: 1,
          policy: 'hybrid-required',
          origin: url.origin,
          peerFingerprint256: security.peerFingerprint256,
          verifiedAt: Date.now(),
        },
      };
      // Commit trust before switching the active transport. Failed saves leave the old channel intact.
      await save(next);
      this.client?.close();
      this.client = candidate;
      candidate = undefined;
      this.trust = next.transportTrust;
      return { credentials: next, result: 'upgraded' };
    } catch {
      return { credentials, result: 'deferred' };
    } finally {
      candidate?.close();
    }
  }

  close(): void {
    this.client?.close();
    this.client = undefined;
    for (const client of this.initialClients.values()) client.close();
    this.initialClients.clear();
  }
}
