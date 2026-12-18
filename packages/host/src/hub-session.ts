/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { sessionBearer } from './hub/security/session.js';
import {
  clusterUpdate,
  probeSessionOnPeer,
  extractClusterUrls,
  type AuthenticatedClusterPayload,
} from './hub/security/cluster.js';
import type { HttpFetch } from '@haus/ipc/http';
import { HubSessionChannel, type HubPairingRoute } from './hub/security/channel.js';
import {
  isLoopbackHttpUrl,
  embeddedRequest,
  resumeEmbedded,
  resolveHubSecurityState,
  type HubSecuritySnapshot,
} from '@haus/core/hub';
import type { HubTransportTrust } from '@haus/core/protocol';
import type { ClientSessionCredentials, ClientSessionView } from '@haus/core/auth';
import {
  isSessionExpired,
  sanitizeSessionForRenderer,
  validateSessionCredentials,
} from '@haus/core/auth';
import { orderClusterCandidateUrls, type PairingGrant } from '@haus/core/pairing';
import { onboardHubSession } from './hub/security/onboarding.js';

export { HubCredentialSaveError } from './hub/security/errors.js';

export type HubSessionStatus = 'disconnected' | 'connecting' | 'connected' | 'reauth-required';

export interface HubSessionEvent extends HubSecuritySnapshot {
  readonly type: 'hub-session';
  readonly status: HubSessionStatus;
  readonly session: ClientSessionView | null;
  readonly error?: string;
}

export interface HubSessionManagerDependencies {
  readonly store: {
    assertAvailable(): void;
    loadHubSession(): Promise<ClientSessionCredentials | null>;
    saveHubSession(credentials: ClientSessionCredentials): Promise<void>;
    clearHubSession(): Promise<void>;
  };
  readonly emit: (event: HubSessionEvent) => void;
  readonly fetchFn?: HttpFetch;
  readonly now?: () => number;
  readonly channel?: HubSessionChannel;
}

export class DesktopHubSessionManager {
  private currentStatus: HubSessionStatus = 'disconnected';
  private credentials: ClientSessionCredentials | null = null;
  private readonly store: HubSessionManagerDependencies['store'];
  private readonly emit: (event: HubSessionEvent) => void;
  private readonly fetch: HttpFetch;
  private readonly now: () => number;
  private operations: Promise<unknown> = Promise.resolve();
  private resuming?: Promise<ClientSessionView | null>;
  private readonly channel: HubSessionChannel;
  private securityMigration?: HubSessionEvent['securityMigration'];

  constructor(dependencies: HubSessionManagerDependencies) {
    this.store = dependencies.store;
    this.emit = dependencies.emit;
    this.channel =
      dependencies.channel ??
      new HubSessionChannel(dependencies.fetchFn ?? globalThis.fetch.bind(globalThis));
    this.fetch = this.channel.fetch;
    this.now = dependencies.now ?? (() => Date.now());
  }

  get status(): HubSessionStatus {
    return this.currentStatus;
  }
  readonly request: HttpFetch = (input, init) => {
    if (this.credentials?.nanoPin && this.credentials.nanoPin !== this.embedded?.pin)
      return Promise.reject(new Error('embedded_pin_mismatch'));
    return this.fetch(input, init);
  };
  closeTransport(): void {
    this.channel.close();
  }
  preparePairing(baseUrl: string): Promise<HubPairingRoute> {
    return this.channel.preparePairing(baseUrl);
  }
  get embeddedScope() {
    const c = this.credentials;
    return c?.nanoPin ? c.hubId + '.' + c.sessionId : undefined;
  }
  async relocate(origin: string, pin: string) {
    const saved = this.credentials ?? (await this.store.loadHubSession());
    if (saved?.transportTrust) throw new Error('hub_security_downgrade_rejected');
    if (saved?.nanoPin && saved.nanoPin !== pin) throw new Error('embedded_pin_mismatch');
    if (!saved?.nanoPin) return false;
    await this.pinEmbedded(origin, pin);
    const next = await resumeEmbedded(
      embeddedRequest(this.request, origin),
      { ...saved, hubUrl: origin },
      this.now(),
    );
    await this.acceptEmbedded(next);
    return true;
  }
  get embedded() {
    return this.channel.embedded;
  }
  pinEmbedded(origin: string, pin: string) {
    return this.channel.pinEmbedded(origin, pin);
  }
  acceptEmbedded(next: ClientSessionCredentials) {
    return this.enqueue(async () => {
      if (
        !next.nanoPin ||
        this.embedded?.pin !== next.nanoPin ||
        this.embedded.origin !== next.hubUrl
      )
        throw new Error('embedded_pin_mismatch');
      try {
        this.store.assertAvailable();
        await this.store.saveHubSession(next);
      } catch (error) {
        await this.revokeSession(next);
        throw error;
      }
      this.credentials = next;
      this.setStatus('connected', undefined, this.getSession());
    });
  }
  get securitySnapshot(): HubSecuritySnapshot {
    const security = this.channel.security;
    return {
      ...(this.credentials?.nanoPin ? { embedded: true } : {}),
      ...(security ? { security } : {}),
      securityState: resolveHubSecurityState(
        Boolean(this.credentials),
        Boolean(this.credentials?.transportTrust),
        security,
      ),
      ...(this.securityMigration ? { securityMigration: this.securityMigration } : {}),
    };
  }

  /** Main-process only: the Hub origin and bearer for REST calls. Never crosses IPC. */
  bearer() {
    return sessionBearer(this.credentials);
  }

  getSession(): ClientSessionView | null {
    if (!this.credentials) return null;
    return sanitizeSessionForRenderer(this.credentials, this.now());
  }

  /** Updates known peer Hub URLs for the Home network and switches active coordinator when reachable. */
  async syncClusterEndpoints(
    memberUrls: readonly string[],
    preferredCoordinatorUrl?: string,
  ): Promise<void> {
    const current = this.credentials;
    if (!current || current.nanoPin) return;
    const next = await clusterUpdate(this.fetch, current, memberUrls, preferredCoordinatorUrl);
    if (next && current === this.credentials) {
      this.credentials = next;
      await this.store.saveHubSession(next);
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.operations.catch(() => undefined).then(operation);
    this.operations = task;
    return task;
  }

  onboard(
    hubUrl: string,
    grant: PairingGrant,
    clusterUrls?: readonly string[],
    transportTrust?: HubTransportTrust,
  ): Promise<ClientSessionView> {
    return this.enqueue(async () => {
      this.setStatus('connecting');
      try {
        const result = await onboardHubSession(
          {
            store: this.store,
            fetch: this.fetch,
            channel: this.channel,
            now: this.now,
            revoke: (credentials) => this.revokeSession(credentials),
          },
          hubUrl,
          grant,
          clusterUrls,
          transportTrust,
        );
        this.credentials = result.credentials;
        this.setStatus('connected', undefined, result.view);
        return result.view;
      } catch (error) {
        this.setStatus('disconnected', 'onboarding_failed');
        throw error;
      }
    });
  }

  resume(): Promise<ClientSessionView | null> {
    this.resuming ??= this.enqueue(() => this.resumeOnce()).finally(() => {
      this.resuming = undefined;
    });
    return this.resuming;
  }

  private async resumeOnce(): Promise<ClientSessionView | null> {
    this.store.assertAvailable();
    let creds: ClientSessionCredentials | null = null;

    try {
      creds = await this.store.loadHubSession();
    } catch {
      this.credentials = null;
      this.setStatus('reauth-required', 'session_unreadable');
      return null;
    }

    if (!creds) {
      this.credentials = null;
      this.setStatus('disconnected');
      return null;
    }

    this.credentials = creds;
    this.setStatus('connecting');
    if (creds.nanoPin) {
      try {
        await this.pinEmbedded(creds.hubUrl, creds.nanoPin);
        const next = await resumeEmbedded(
          embeddedRequest(this.request, creds.hubUrl),
          creds,
          this.now(),
        );
        await this.store.saveHubSession(next);
        this.credentials = next;
        const view = this.getSession();
        this.setStatus('connected', undefined, view);
        return view;
      } catch (error) {
        if (error instanceof Error && Reflect.get(error, 'status') === 401) {
          this.credentials = null;
          this.setStatus('reauth-required', 'session_invalid');
          await this.store.clearHubSession();
        } else this.setStatus('disconnected', 'embedded_unreachable');
        return null;
      }
    }
    if (!creds.transportTrust && !isLoopbackHttpUrl(creds.hubUrl)) {
      const migration = await this.channel.upgrade(creds, (next) =>
        this.store.saveHubSession(next),
      );
      this.credentials = migration.credentials;
      this.securityMigration = migration.result;
      creds = migration.credentials;
      if (!creds.transportTrust) {
        this.setStatus('disconnected', 'hybrid_transport_required');
        return null;
      }
    }
    this.channel.useTrust(creds.transportTrust);

    if (isSessionExpired(creds, this.now())) {
      if (creds.refreshToken) {
        return this.reauth(creds);
      }
      this.setStatus('reauth-required', 'session_expired');
      return null;
    }

    const candidateUrls = orderClusterCandidateUrls(creds.hubUrl, creds.clusterUrls);
    let lastStatusError: string | undefined;

    for (let idx = 0; idx < candidateUrls.length; idx++) {
      const targetUrl = candidateUrls[idx]!;
      try {
        const url = `${targetUrl}/api/auth/resume`;
        const request: RequestInit = {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${creds.sessionToken}`,
          },
          body: JSON.stringify({ sessionId: creds.sessionId }),
        };
        let res: Response;
        try {
          res = await this.fetch(url, request);
        } catch (error) {
          if (!(error instanceof TypeError) || idx > 0) throw error;
          // Resume only verifies an existing session, so retrying it cannot duplicate an action.
          res = await this.fetch(url, request);
        }

        if (res.ok) {
          const data = (await res.json()) as {
            status: string;
            session: ClientSessionView;
            cluster?: unknown;
          };
          const sameHubOrFailover =
            targetUrl === creds.hubUrl ? data.session?.hubId === creds.hubId : true;
          if (
            data.status === 'active' &&
            data.session?.sessionId === creds.sessionId &&
            sameHubOrFailover &&
            data.session.homeId === creds.homeId &&
            data.session.clientId === creds.clientId
          ) {
            const extracted = extractClusterUrls(targetUrl, creds.clusterUrls, data.cluster);
            let nextUrl = targetUrl;
            const preferredCoord =
              data.cluster &&
              typeof data.cluster === 'object' &&
              typeof (data.cluster as AuthenticatedClusterPayload).coordinatorUrl === 'string'
                ? (data.cluster as AuthenticatedClusterPayload).coordinatorUrl!.replace(/\/+$/, '')
                : undefined;
            if (
              preferredCoord &&
              preferredCoord !== targetUrl &&
              !preferredCoord.includes('://127.0.0.1') &&
              (await probeSessionOnPeer(this.fetch, creds, preferredCoord))
            ) {
              nextUrl = preferredCoord;
            }
            if (
              nextUrl !== creds.hubUrl ||
              JSON.stringify(extracted.clusterUrls ?? []) !==
                JSON.stringify(creds.clusterUrls ?? [])
            ) {
              const updated: ClientSessionCredentials = {
                ...creds,
                hubUrl: nextUrl,
                ...(extracted.clusterUrls ? { clusterUrls: extracted.clusterUrls } : {}),
              };
              this.credentials = updated;
              await this.store.saveHubSession(updated).catch(() => undefined);
            }
            const migration = await this.channel.upgrade(this.credentials ?? creds, (next) =>
              this.store.saveHubSession(next),
            );
            this.credentials = migration.credentials;
            this.securityMigration = migration.result;
            const view = sanitizeSessionForRenderer(data.session, this.now());
            this.setStatus('connected', undefined, view);
            return view;
          }
        }

        if (res.status === 401) {
          const errorData = (await res.json().catch(() => ({}))) as { error?: string };
          if (errorData.error === 'session_expired' && creds.refreshToken) {
            return this.reauth({ ...creds, hubUrl: targetUrl });
          }
          if (errorData.error === 'session_revoked') {
            await this.store.clearHubSession();
            this.credentials = null;
          }
          this.setStatus('reauth-required', errorData.error ?? 'session_invalid');
          return null;
        }

        lastStatusError = `http_${res.status}`;
      } catch {
        // Try next Hub in the Home cluster before reporting offline.
      }
    }

    this.setStatus('disconnected', lastStatusError ?? 'hub_unreachable');
    return null;
  }

  async reconnect(): Promise<boolean> {
    if (!this.credentials) return false;
    const view = await this.resume();
    return view !== null;
  }

  logout(): Promise<void> {
    return this.enqueue(() => this.logoutOnce());
  }

  private async logoutOnce(): Promise<void> {
    const creds = this.credentials;
    this.credentials = null;
    try {
      await this.store.clearHubSession();
    } finally {
      if (creds) await this.revokeSession(creds).catch(() => undefined);
      this.channel.useTrust(undefined);
      this.setStatus('disconnected');
    }
  }

  private async revokeSession(creds: ClientSessionCredentials): Promise<void> {
    if (creds.nanoPin && this.embedded?.pin !== creds.nanoPin)
      throw new Error('embedded_pin_mismatch');
    const response = await this.fetch(`${creds.hubUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${creds.sessionToken}`,
      },
    });
    if (!response.ok && response.status !== 401) {
      throw new Error(`Logout failed: HTTP ${response.status}`);
    }
  }

  private async reauth(creds: ClientSessionCredentials): Promise<ClientSessionView | null> {
    if (!creds.refreshToken) {
      this.setStatus('reauth-required', 'missing_refresh_token');
      return null;
    }
    const candidateUrls = orderClusterCandidateUrls(creds.hubUrl, creds.clusterUrls);
    let anyNetworkAttemptFailed = false;
    for (const targetUrl of candidateUrls) {
      try {
        const reachedHubUrl = targetUrl.replace(/\/+$/, '');
        const res = await this.fetch(`${reachedHubUrl}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId: creds.sessionId,
            refreshToken: creds.refreshToken,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            status: string;
            credentials: ClientSessionCredentials;
          };
          const renewed = validateSessionCredentials(data?.credentials);
          const sameHubOrFailover =
            reachedHubUrl === creds.hubUrl.replace(/\/+$/, '')
              ? renewed?.hubId === creds.hubId
              : true;
          if (
            data.status === 'renewed' &&
            renewed &&
            renewed.sessionId === creds.sessionId &&
            sameHubOrFailover &&
            renewed.homeId === creds.homeId &&
            renewed.clientId === creds.clientId
          ) {
            const nextCredentials: ClientSessionCredentials = {
              ...renewed,
              ...(creds.transportTrust ? { transportTrust: creds.transportTrust } : {}),
              hubUrl: reachedHubUrl,
              ...(creds.clusterUrls ? { clusterUrls: creds.clusterUrls } : {}),
            };
            await this.store.saveHubSession(nextCredentials);
            this.credentials = nextCredentials;
            const view = sanitizeSessionForRenderer(nextCredentials, this.now());
            this.setStatus('connected', undefined, view);
            return view;
          }
        }

        if (res.status === 401) {
          this.setStatus('reauth-required', 'reauth_failed');
          return null;
        }
      } catch {
        anyNetworkAttemptFailed = true;
      }
    }

    this.setStatus(
      anyNetworkAttemptFailed ? 'disconnected' : 'reauth-required',
      anyNetworkAttemptFailed ? 'hub_unreachable' : 'reauth_failed',
    );
    return null;
  }

  private setStatus(
    status: HubSessionStatus,
    error?: string,
    view: ClientSessionView | null = this.getSession(),
  ): void {
    this.currentStatus = status;
    this.emit({
      type: 'hub-session',
      status,
      session: view,
      error,
      ...this.securitySnapshot,
    });
  }
}
