/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { embeddedAddress } from '@haus/core/hub';
import { EmbeddedSession, type TransportFactory } from './embedded.js';
import { isHubOfHome } from './identity.js';
import type { ClientSessionCredentials, ClientSessionView } from '@haus/core/auth';
import { isSessionExpired, sanitizeSessionForRenderer } from '@haus/core/auth';
import {
  orderClusterCandidateUrls,
  type ClientIdentity,
  type HomeInvitation,
  type PairingGrant,
} from '@haus/core/pairing';
import type { MobilePersistence } from '../storage/mobile-persistence.js';
import { mergeMobileClusterUrls } from './cluster.js';

export type MobileHubSessionStatus =
  'disconnected' | 'connecting' | 'connected' | 'reauth-required';

export const MOBILE_HUB_PAIRING_REQUIRED = 'pairing_code_required';

export interface MobileHubSessionEvent {
  readonly type: 'hub-session';
  readonly status: MobileHubSessionStatus;
  readonly session: ClientSessionView | null;
  readonly error?: string;
}

export interface MobileHubSessionDependencies {
  readonly storage: Pick<
    MobilePersistence,
    'loadHubSession' | 'saveHubSession' | 'clearHubSession'
  >;
  readonly emit?: (event: MobileHubSessionEvent) => void;
  readonly pinned?: TransportFactory;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  /** How the device calls itself to a hub, and as what it asks to be let in. */
  readonly client?: Pick<ClientIdentity, 'clientName' | 'role'>;
}

const isLoopback = (url: string): boolean => /^https?:\/\/(127\.|localhost|\[::1\])/i.test(url);

export class MobileHubSessionManager {
  private currentStatus: MobileHubSessionStatus = 'disconnected';
  private credentials: ClientSessionCredentials | null = null;
  private pendingChallenge?: {
    readonly url: string;
    readonly sessionId: string;
    readonly hubId: string;
    readonly homeId: string;
    readonly hubName?: string;
  };
  private readonly storage: MobileHubSessionDependencies['storage'];
  private readonly emit: (event: MobileHubSessionEvent) => void;
  private readonly fetch: typeof fetch;
  private resuming?: Promise<ClientSessionView | null>;
  private readonly embedded: EmbeddedSession;
  get pinned() {
    return this.credentials?.nanoPin ? this.embedded.active : undefined;
  }
  private readonly now: () => number;
  private readonly client: Pick<ClientIdentity, 'clientName' | 'role'>;

  constructor(dependencies: MobileHubSessionDependencies) {
    this.client = dependencies.client ?? { clientName: 'Haus Mobile', role: 'admin' };
    this.embedded = new EmbeddedSession(dependencies.pinned, this.client.clientName);
    this.storage = dependencies.storage;
    this.emit = dependencies.emit ?? (() => {});
    this.fetch = dependencies.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.now = dependencies.now ?? (() => Date.now());
  }

  get status(): MobileHubSessionStatus {
    return this.currentStatus;
  }

  bearer(): { url: string; token: string; clusterUrls?: readonly string[] } | null {
    return this.credentials
      ? {
          url: this.credentials.hubUrl.replace(/\/+$/, ''),
          token: this.credentials.sessionToken,
          ...(this.credentials.clusterUrls ? { clusterUrls: this.credentials.clusterUrls } : {}),
        }
      : null;
  }

  getSession(): ClientSessionView | null {
    if (!this.credentials) return null;
    return sanitizeSessionForRenderer(this.credentials, this.now());
  }

  async provisionWifi(url: string, ssid: string, password: string, pop: string) {
    if (this.credentials) throw new Error('invalid_provisioning_target');
    return this.embedded.provision(url, ssid, password, pop);
  }

  cancelPairing(): void {
    this.embedded.cancel();
    this.pendingChallenge = undefined;
  }

  /** Comes in with what somebody of the home has opened. A hub that is another one hears no code. */
  async join({ hubUrl, homeId, sessionId, code }: HomeInvitation) {
    const answer = await this.fetch(`${hubUrl}/api/auth/identity`);
    const { hub } = (await answer.json().catch(() => ({}))) as {
      hub?: { hubId?: string; homeId?: string; name?: string; homeName?: string };
    };
    if (!answer.ok || !hub?.hubId) throw new Error('That address is not a Haus Hub.');
    if (hub.homeId !== homeId) throw new Error('This invitation is for another home.');
    const hubName = hub.homeName || hub.name;
    this.pendingChallenge = { url: hubUrl, sessionId, hubId: hub.hubId, homeId, hubName };
    return this.pairWithHub(hubUrl, code);
  }

  async pairWithHub(
    hubUrl: string,
    code?: string,
    hintClusterUrls?: readonly string[],
  ): Promise<{ session: ClientSessionView; hubName?: string }> {
    const address = embeddedAddress(hubUrl);
    if (address) {
      const saved = this.credentials ?? (await this.storage.loadHubSession());
      if (saved?.nanoPin && saved.nanoPin !== address.pin) throw new Error('embedded_pin_mismatch');
      if (saved?.transportTrust) throw new Error('hub_security_downgrade_rejected');
      const credentials =
        !code && saved?.nanoPin === address.pin
          ? await this.embedded.restore({ ...saved, hubUrl: address.origin }, this.now())
          : await this.embedded.pair(address, code, this.now());
      try {
        await this.storage.saveHubSession(credentials);
      } catch (error) {
        const channel = this.embedded.active;
        if (channel)
          await channel.fetch(credentials.hubUrl + '/api/auth/logout', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + credentials.sessionToken },
          });
        this.embedded.clear();
        throw error;
      }
      this.credentials = credentials;
      const session = sanitizeSessionForRenderer(credentials, this.now());
      this.setStatus('connected', undefined, session);
      return { session, hubName: 'Haus Nano' };
    }
    const base = hubUrl.trim().replace(/\/+$/, '');
    const saved = this.credentials ?? (await this.storage.loadHubSession());
    if (saved?.nanoPin && new URL(base).origin === saved.hubUrl)
      throw new Error('embedded_pin_required');
    let effectiveCode = code?.replace(/[\s-]+/g, '').toUpperCase();
    if (!effectiveCode || !this.pendingChallenge || this.pendingChallenge.url !== base) {
      const idRes = await this.fetch(`${base}/api/auth/identity`);
      const idBody = (await idRes.json().catch(() => ({}))) as {
        hub?: {
          product?: string;
          hubId?: string;
          homeId?: string;
          name?: string;
          homeName?: string;
        };
      };
      const hub = idBody?.hub;
      if (!idRes.ok || !hub?.hubId || !hub?.homeId) {
        throw new Error('That address is not a Haus Hub.');
      }
      if (hub.product && /^(nano|mini)(-|$)/.test(hub.product))
        throw new Error('embedded_pin_required');
      const chRes = await this.fetch(`${base}/api/auth/challenge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const offer = (await chRes.json().catch(() => ({}))) as {
        sessionId?: string;
        challengeCode?: string;
        firstOnboarding?: boolean;
      };
      if (!chRes.ok || !offer.sessionId) {
        throw new Error('The Hub could not start pairing.');
      }
      this.pendingChallenge = {
        url: base,
        sessionId: offer.sessionId,
        hubId: hub.hubId,
        homeId: hub.homeId,
        hubName: hub.homeName || hub.name,
      };
      if (!effectiveCode) {
        if (offer.firstOnboarding && offer.challengeCode) {
          effectiveCode = offer.challengeCode.replace(/[\s-]+/g, '').toUpperCase();
        } else {
          throw new Error(MOBILE_HUB_PAIRING_REQUIRED);
        }
      }
    }

    const pending = this.pendingChallenge!;
    this.pendingChallenge = undefined;
    const clientId = `mobile-${Math.random().toString(36).slice(2, 12)}`;
    const confRes = await this.fetch(`${base}/api/auth/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: pending.sessionId,
        challengeCode: effectiveCode,
        expectedHomeId: pending.homeId,
        client: { clientId, ...this.client },
      }),
    });
    const confBody = (await confRes.json().catch(() => ({}))) as {
      grant?: PairingGrant;
      error?: string;
    };
    if (!confRes.ok || !confBody.grant) {
      throw new Error(
        confBody.error === 'invalid_pairing_code'
          ? 'That pairing code is not correct. Start again.'
          : 'The pairing code was not accepted.',
      );
    }
    const session = await this.onboard(base, confBody.grant, hintClusterUrls);
    return { session, hubName: pending.hubName };
  }

  async onboard(
    hubUrl: string,
    grant: PairingGrant,
    hintClusterUrls?: readonly string[],
  ): Promise<ClientSessionView> {
    this.setStatus('connecting');

    const cleanHubUrl = hubUrl.replace(/\/+$/, '');
    const res = await this.fetch(`${cleanHubUrl}/api/auth/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant }),
    });

    if (!res.ok) {
      this.setStatus('disconnected', 'onboarding_failed');
      throw new Error(`Onboarding failed: HTTP ${res.status}`);
    }

    const payload = (await res.json()) as {
      session: ClientSessionView;
      credentials: ClientSessionCredentials;
      cluster?: unknown;
    };

    if (!payload?.credentials || !payload?.session) {
      this.setStatus('disconnected', 'invalid_onboarding_response');
      throw new Error('Invalid onboarding payload from Hub.');
    }

    // The address that worked comes first. The one the Hub gives for itself can be wrong behind a
    // mapped port, but may be the only one that still works after the network changes.
    const advertised = payload.credentials.hubUrl.replace(/\/+$/, '');
    const others = isLoopback(advertised) ? [] : [advertised];
    const clusterUrls = mergeMobileClusterUrls(
      cleanHubUrl,
      [...(hintClusterUrls ?? []), ...others],
      payload.cluster,
    );
    const stored: ClientSessionCredentials = {
      ...payload.credentials,
      hubUrl: cleanHubUrl,
      ...(clusterUrls ? { clusterUrls } : {}),
    };
    this.credentials = stored;
    await this.storage.saveHubSession(stored);
    const view = sanitizeSessionForRenderer(payload.session, this.now());
    this.setStatus('connected', undefined, view);
    return view;
  }

  resume(): Promise<ClientSessionView | null> {
    this.resuming ??= this.resumeOnce().finally(() => {
      this.resuming = undefined;
    });
    return this.resuming;
  }

  private async resumeOnce(): Promise<ClientSessionView | null> {
    let creds: ClientSessionCredentials | null = null;

    try {
      creds = await this.storage.loadHubSession();
    } catch {
      this.setStatus('reauth-required', 'session_unreadable');
      return null;
    }

    if (!creds) {
      this.setStatus('disconnected');
      return null;
    }

    this.credentials = creds;

    if (creds.nanoPin) {
      try {
        const next = await this.embedded.restore(creds, this.now());
        if (this.credentials !== creds) return null;
        await this.storage.saveHubSession(next);
        this.credentials = next;
        const session = this.getSession();
        this.setStatus('connected', undefined, session);
        return session;
      } catch (error) {
        if (error instanceof Error && Reflect.get(error, 'status') === 401) {
          this.credentials = null;
          this.embedded.clear();
          this.setStatus('reauth-required', 'session_invalid');
          await this.storage.clearHubSession();
        } else this.setStatus('disconnected', 'hub_unreachable');
        return null;
      }
    }
    if (isSessionExpired(creds, this.now())) {
      if (creds.refreshToken) {
        return this.reauth(creds);
      }
      this.setStatus('reauth-required', 'session_expired');
      return null;
    }

    this.setStatus('connecting');

    const candidateUrls = orderClusterCandidateUrls(creds.hubUrl, creds.clusterUrls);
    let lastHttpError: string | undefined;

    for (const targetUrl of candidateUrls) {
      try {
        if (!(await isHubOfHome(this.fetch, targetUrl, creds.homeId))) continue;
        const res = await this.fetch(`${targetUrl}/api/auth/resume`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${creds.sessionToken}`,
          },
          body: JSON.stringify({ sessionId: creds.sessionId }),
        });

        if (res.ok) {
          const data = (await res.json()) as {
            status: string;
            session: ClientSessionView;
            cluster?: unknown;
          };
          if (data.status === 'active' && data.session) {
            const clusterUrls = mergeMobileClusterUrls(targetUrl, creds.clusterUrls, data.cluster);
            if (
              targetUrl !== creds.hubUrl ||
              JSON.stringify(clusterUrls ?? []) !== JSON.stringify(creds.clusterUrls ?? [])
            ) {
              const updated: ClientSessionCredentials = {
                ...creds,
                hubUrl: targetUrl,
                ...(clusterUrls ? { clusterUrls } : {}),
              };
              this.credentials = updated;
              await this.storage.saveHubSession(updated).catch(() => undefined);
            }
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
            await this.storage.clearHubSession();
            this.credentials = null;
          }
          this.setStatus('reauth-required', errorData.error ?? 'session_invalid');
          return null;
        }

        lastHttpError = `http_${res.status}`;
      } catch {
        // Try next Hub in the Home cluster before reporting offline.
      }
    }

    this.setStatus('disconnected', lastHttpError ?? 'hub_unreachable');
    return null;
  }

  async reconnect(): Promise<boolean> {
    if (!this.credentials) return false;
    const view = await this.resume();
    return view !== null;
  }

  async logout(): Promise<void> {
    const creds = this.credentials;
    if (creds) {
      try {
        const send = creds.nanoPin ? this.pinned?.fetch : this.fetch;
        if (!send) throw new Error('embedded_pin_unavailable');
        await send(`${creds.hubUrl}/api/auth/logout`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${creds.sessionToken}`,
          },
        });
      } catch {
        // Best effort
      }
    }

    this.embedded.clear();
    await this.storage.clearHubSession();
    this.credentials = null;
    this.setStatus('disconnected');
  }

  private async reauth(creds: ClientSessionCredentials): Promise<ClientSessionView | null> {
    if (!creds.refreshToken) {
      this.setStatus('reauth-required', 'missing_refresh_token');
      return null;
    }

    const candidateUrls = orderClusterCandidateUrls(creds.hubUrl, creds.clusterUrls);
    let missing = false;

    for (const targetUrl of candidateUrls) {
      try {
        if (!(await isHubOfHome(this.fetch, targetUrl, creds.homeId))) {
          missing = true;
          continue;
        }
        const res = await this.fetch(`${targetUrl}/api/auth/refresh`, {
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
          if (data.status === 'renewed' && data.credentials) {
            const nextCreds: ClientSessionCredentials = {
              ...data.credentials,
              hubUrl: targetUrl,
              ...(creds.clusterUrls ? { clusterUrls: creds.clusterUrls } : {}),
            };
            this.credentials = nextCreds;
            await this.storage.saveHubSession(nextCreds);
            const view = sanitizeSessionForRenderer(nextCreds, this.now());
            this.setStatus('connected', undefined, view);
            return view;
          }
        }

        if (res.status === 401) {
          this.setStatus('reauth-required', 'reauth_failed');
          return null;
        }
      } catch {
        missing = true;
      }
    }

    this.setStatus(
      missing ? 'disconnected' : 'reauth-required',
      missing ? 'hub_unreachable' : 'reauth_failed',
    );
    return null;
  }

  private setStatus(
    status: MobileHubSessionStatus,
    error?: string,
    view: ClientSessionView | null = this.getSession(),
  ): void {
    this.currentStatus = status;
    this.emit({
      type: 'hub-session',
      status,
      session: view,
      error,
    });
  }
}
