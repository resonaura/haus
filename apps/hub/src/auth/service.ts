/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import {
  type ClientIdentity,
  type ClientRole,
  type HubIdentity,
  type HubIdentityClusterInfo,
  HubPairing,
  validatePairingGrant,
  type PairingGrant,
  type PairingOffer,
} from '@haus/core/pairing';
import {
  type ClientSession,
  type ClientSessionCredentials,
  type ClientSessionView,
  issueSessionFromGrant,
  refreshClientSession,
  revokeClientSession,
  type SessionRefreshResult,
  type SessionResumeResult,
  type TokenGenerator,
  toSessionView,
  verifySessionToken,
} from '@haus/core/auth';
import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { ClientSessionEntity } from '../storage/standalone/entities.js';
import type { Transactions } from '../storage/transactions.js';
import { HomePeople } from './people.js';
import {
  collectRevokedClientSessions,
  fromSessionRow,
  hashSessionSecret,
  toSessionRow,
} from './session-row.js';

export interface HubAuthConfig {
  readonly hubId?: string;
  readonly homeId?: string;
  readonly hubName?: string;
  readonly hubUrl?: string;
  readonly apiToken?: string;
  readonly sessionTtlMs?: number;
  readonly now?: () => number;
  readonly tokenGenerator?: TokenGenerator;
  readonly transactions?: Transactions;
}

export interface PendingPairing {
  readonly sessionId: string;
  readonly challengeCode: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export class HubAuthService {
  private readonly sessions = new Map<string, ClientSession>();
  private readonly tokens = new Map<string, string>(); // tokenHash -> sessionId
  private readonly pendingPairings = new Map<string, PendingPairing>();
  private readonly pairingListeners = new Set<() => void>();
  private readonly sessionListeners = new Set<() => void>();
  private readonly revocationListeners = new Set<(clientId: string, sessionId?: string) => void>();
  private readonly now: () => number;
  private readonly tokenGen: TokenGenerator;
  private readonly hubId: string;
  private homeId: string;
  private hubName: string;
  private readonly hubUrl: string;
  private transactions?: Transactions;
  private clusterTopologyProvider?: () => {
    readonly homeName?: string;
    readonly publicCluster: HubIdentityClusterInfo;
    readonly authenticated: unknown;
  };
  public readonly pairing = new HubPairing();
  readonly people = new HomePeople({
    sessions: this.sessions,
    now: () => this.now(),
    persist: (session) => this.persistSession(session),
    signOut: (sessionId) => this.logout(sessionId),
  });

  constructor(private readonly config: HubAuthConfig = {}) {
    this.hubId = config.hubId ?? 'hub-standalone-01';
    this.homeId = config.homeId ?? 'home-default';
    this.hubName = config.hubName ?? 'Haus Hub';
    this.hubUrl = config.hubUrl ?? 'http://127.0.0.1:8124';
    this.now = config.now ?? (() => Date.now());
    this.tokenGen = config.tokenGenerator ?? (() => randomBytes(32).toString('hex'));
    this.transactions = config.transactions;
    if (config.apiToken && config.apiToken.trim().length > 0) {
      this.registerToken(config.apiToken.trim(), {
        clientId: 'configured-api-client',
        clientRole: 'admin',
        clientName: 'Configured API Token',
      });
    }
  }

  attachTransactions = (transactions?: Transactions): void => {
    this.transactions = transactions;
  };

  onSessionChange = (listener: () => void): (() => void) => {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  };

  onClientRevoked = (listener: (clientId: string, sessionId?: string) => void): (() => void) => {
    this.revocationListeners.add(listener);
    return () => this.revocationListeners.delete(listener);
  };

  private async persistSession(session: ClientSession): Promise<void> {
    if (!this.transactions) return;
    const row = toSessionRow(session);
    await this.transactions.run(async (manager) => {
      await manager.upsert(ClientSessionEntity, row, ['sessionId']);
    });
    for (const listener of this.sessionListeners) listener();
  }

  async loadPersistedSessions(): Promise<void> {
    if (!this.transactions) return;
    await this.transactions.run(async (manager) => {
      for (const row of await manager.find(ClientSessionEntity)) {
        const decoded = fromSessionRow(row);
        if (!decoded) continue;
        const previous = this.sessions.get(decoded.sessionId);
        if (previous && previous.token !== decoded.token) this.tokens.delete(previous.token);
        this.sessions.set(decoded.sessionId, decoded);
        if (decoded.revoked) this.tokens.delete(decoded.token);
        else this.tokens.set(decoded.token, decoded.sessionId);
      }
    });
  }

  hasAdminSessions(): boolean {
    for (const session of this.sessions.values()) {
      if (
        session.clientRole === 'admin' &&
        !session.revoked &&
        session.clientId !== 'configured-api-client'
      ) {
        return true;
      }
    }
    return false;
  }

  setClusterTopologyProvider(
    provider?: () => {
      readonly homeName?: string;
      readonly publicCluster: HubIdentityClusterInfo;
      readonly authenticated: unknown;
    },
  ): void {
    this.clusterTopologyProvider = provider;
  }

  getAuthenticatedClusterInfo(): unknown {
    return this.clusterTopologyProvider?.().authenticated;
  }

  getIdentitySummary(): HubIdentity {
    return {
      hubId: this.hubId,
      homeId: this.homeId,
      name: this.hubName,
      onboarded: this.hasAdminSessions(),
    };
  }

  getIdentity(): HubIdentity {
    const base = this.getIdentitySummary();
    const topo = this.clusterTopologyProvider?.();
    if (!topo) return base;
    return {
      ...base,
      ...(topo.homeName ? { homeName: topo.homeName } : {}),
      cluster: topo.publicCluster,
    };
  }

  getHubUrl(): string {
    return this.hubUrl;
  }
  setHomeId(homeId: string): void {
    this.homeId = homeId;
  }
  setHubName(name: string): void {
    if (name.trim()) this.hubName = name.trim().slice(0, 80);
  }

  createChallenge(params?: { challengeCode?: string; ttlMs?: number }): PairingOffer & {
    challengeCode: string;
  } {
    const challengeCode =
      params?.challengeCode?.trim() || randomBytes(4).toString('hex').toUpperCase();
    const offer = this.pairing.createSession({
      hub: this.getIdentity(),
      challengeCode,
      ttlMs: params?.ttlMs,
      now: this.now(),
    });
    return { ...offer, challengeCode };
  }

  /**
   * For an un-onboarded Hub (first claim), pairing code is auto-approved and returned
   * directly to the connecting client for zero-friction setup.
   * For subsequent clients, the challenge code is generated, logged, and broadcast to
   * connected admin sessions as a pending pairing modal/notification.
   */
  openChallenge(
    params: { challengeCode?: string; ttlMs?: number } | undefined,
    caller?: ClientSession,
  ): PairingOffer & { challengeCode?: string; firstOnboarding?: boolean } {
    const isFirstOnboarding = !this.hasAdminSessions();
    const admin = caller?.clientRole === 'admin' && !caller.revoked;
    const created = this.createChallenge({
      ttlMs: params?.ttlMs,
      challengeCode: admin ? params?.challengeCode : undefined,
    });
    if (admin) return { ...created, firstOnboarding: false };
    if (isFirstOnboarding) {
      new Logger('Pairing').log(
        `First onboarding challenge auto-approved for session ${created.sessionId}`,
      );
      return {
        ...created,
        challengeCode: created.challengeCode,
        firstOnboarding: true,
      };
    }
    new Logger('Pairing').warn(
      `Pairing code ${created.challengeCode} for session ${created.sessionId}`,
    );
    this.addPendingPairing(created.sessionId, created.challengeCode, created.expiresAt);
    return {
      sessionId: created.sessionId,
      hub: created.hub,
      expiresAt: created.expiresAt,
      state: created.state,
      firstOnboarding: false,
    };
  }

  onPendingPairingChange(listener: () => void): () => void {
    this.pairingListeners.add(listener);
    return () => this.pairingListeners.delete(listener);
  }

  private notifyPendingPairingChange(): void {
    for (const listener of this.pairingListeners) {
      try {
        listener();
      } catch {}
    }
  }

  addPendingPairing(sessionId: string, challengeCode: string, expiresAt: number): void {
    this.cleanExpiredPairings();
    this.pendingPairings.set(sessionId, {
      sessionId,
      challengeCode,
      createdAt: this.now(),
      expiresAt,
    });
    this.notifyPendingPairingChange();
  }

  listPendingPairings(): PendingPairing[] {
    this.cleanExpiredPairings();
    return Array.from(this.pendingPairings.values());
  }

  dismissPendingPairing(sessionId: string): boolean {
    const deleted = this.pendingPairings.delete(sessionId);
    if (deleted) this.notifyPendingPairingChange();
    return deleted;
  }

  private cleanExpiredPairings(): void {
    const now = this.now();
    let changed = false;
    for (const [id, req] of this.pendingPairings) {
      if (req.expiresAt <= now) {
        this.pendingPairings.delete(id);
        changed = true;
      }
    }
    if (changed) this.notifyPendingPairingChange();
  }

  confirmChallenge(params: {
    sessionId: string;
    client: ClientIdentity;
    challengeCode: string;
    expectedHomeId?: string;
  }): PairingGrant {
    const isFirstOnboarding = !this.hasAdminSessions();
    const invitedAs = this.people.roleOf(params.sessionId);
    const role = isFirstOnboarding ? 'admin' : (invitedAs ?? params.client.role);
    const effectiveClient: ClientIdentity = { ...params.client, role };

    const sessionRecord = this.pairing.getSession(params.sessionId);
    const rawCode = params.challengeCode?.replace(/[\s-]+/g, '').toUpperCase() ?? '';
    const effectiveChallengeCode =
      isFirstOnboarding && !rawCode ? (sessionRecord?.challengeCode ?? rawCode) : rawCode;

    const grant = this.pairing.confirmClient({
      sessionId: params.sessionId,
      client: effectiveClient,
      challengeCode: effectiveChallengeCode,
      expectedHomeId: params.expectedHomeId,
      now: this.now(),
    });
    this.pendingPairings.delete(params.sessionId);
    this.notifyPendingPairingChange();
    return grant;
  }

  registerToken(
    token: string,
    options?: {
      clientId?: string;
      clientRole?: ClientRole;
      clientName?: string;
      sessionId?: string;
    },
  ): ClientSessionView {
    const clean = token.trim();
    if (!clean) {
      throw new Error('invalid_credentials');
    }
    const now = this.now();
    const sessionId = options?.sessionId ?? `csess-${this.tokenGen()}`;
    const tokenHash = hashSessionSecret(clean);
    const session: ClientSession = {
      sessionId,
      hubId: this.hubId,
      homeId: this.homeId,
      clientId: options?.clientId ?? 'local-admin',
      clientRole: options?.clientRole ?? 'admin',
      clientName: options?.clientName ?? 'Local Admin',
      token: tokenHash,
      refreshToken: hashSessionSecret(`refresh-${this.tokenGen()}`),
      issuedAt: now,
      expiresAt: now + (this.config.sessionTtlMs ?? 30 * 24 * 60 * 60 * 1000),
      revoked: false,
    };
    this.sessions.set(sessionId, session);
    this.tokens.set(tokenHash, sessionId);
    return toSessionView(session, now);
  }

  /** Lets in a client that was approved here. The grant is looked up and not believed. */
  async pair(
    presented: PairingGrant,
    options?: { ttlMs?: number },
  ): Promise<{ session: ClientSessionView; credentials: ClientSessionCredentials }> {
    const expected = {
      expectedHubId: this.hubId,
      expectedHomeId: this.homeId,
      now: this.now(),
    };
    // Tells a client that came to the wrong hub, or too late, what is wrong.
    validatePairingGrant(presented, expected);
    const grant = this.pairing.redeemGrant(presented.grantId, expected);
    const { session, credentials } = issueSessionFromGrant(grant, this.hubUrl, {
      ttlMs: options?.ttlMs ?? this.config.sessionTtlMs,
      now: this.now(),
      tokenGenerator: this.tokenGen,
    });

    const storedSession: ClientSession = {
      ...session,
      token: hashSessionSecret(session.token),
      refreshToken: session.refreshToken ? hashSessionSecret(session.refreshToken) : undefined,
    };

    this.sessions.set(storedSession.sessionId, storedSession);
    this.tokens.set(storedSession.token, storedSession.sessionId);
    await this.persistSession(storedSession);

    return {
      session: toSessionView(storedSession, this.now()),
      credentials,
    };
  }

  async resume(sessionId: string, token: string): Promise<SessionResumeResult> {
    const session = this.sessions.get(sessionId);
    if (!session) return { status: 'reauth-required', error: 'invalid_session' };
    const check = verifySessionToken(session, hashSessionSecret(token), this.now());
    if (check === 'revoked') return { status: 'revoked', error: 'session_revoked' };
    if (check === 'expired') return { status: 'expired', error: 'session_expired' };
    if (check === 'invalid_token')
      return { status: 'reauth-required', error: 'invalid_credentials' };
    return { status: 'active', session: toSessionView(session, this.now()) };
  }

  async refresh(
    sessionId: string,
    refreshToken: string,
    options?: { ttlMs?: number },
  ): Promise<SessionRefreshResult> {
    const session = this.sessions.get(sessionId);
    if (!session) return { status: 'reauth-required', error: 'invalid_session' };
    try {
      const { session: updated, credentials } = refreshClientSession(
        session,
        hashSessionSecret(refreshToken),
        {
          ttlMs: options?.ttlMs ?? this.config.sessionTtlMs,
          now: this.now(),
          tokenGenerator: this.tokenGen,
        },
      );

      this.tokens.delete(session.token);

      const fullCredentials: ClientSessionCredentials = {
        ...credentials,
        hubUrl: this.hubUrl,
      };

      const storedUpdated: ClientSession = {
        ...updated,
        token: hashSessionSecret(updated.token),
        refreshToken: updated.refreshToken ? hashSessionSecret(updated.refreshToken) : undefined,
      };

      this.sessions.set(sessionId, storedUpdated);
      this.tokens.set(storedUpdated.token, sessionId);
      await this.persistSession(storedUpdated);

      return {
        status: 'renewed',
        credentials: fullCredentials,
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'reauth_required';
      return {
        status: 'reauth-required',
        error: msg as Extract<SessionRefreshResult, { status: 'reauth-required' }>['error'],
      };
    }
  }

  async logout(sessionId: string, token?: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (
      token &&
      verifySessionToken(session, hashSessionSecret(token), this.now()) === 'invalid_token'
    ) {
      return false;
    }
    const revoked = revokeClientSession(session);
    this.sessions.set(sessionId, revoked);
    this.tokens.delete(session.token);
    for (const listener of this.revocationListeners) listener(session.clientId, sessionId);
    await this.persistSession(revoked);
    return true;
  }

  verifyToken(token: string, now?: number): ClientSession | undefined {
    if (!token) return undefined;
    const tokenHash = hashSessionSecret(token);
    const sessionId = this.tokens.get(tokenHash);
    if (!sessionId) return undefined;
    const session = this.sessions.get(sessionId);
    if (!session) return undefined;
    const check = verifySessionToken(session, tokenHash, now ?? this.now());
    if (check !== 'valid') return undefined;
    return session;
  }

  async authenticate(token: string): Promise<ClientSession | undefined> {
    return this.verifyToken(token);
  }

  async getSession(sessionId: string): Promise<ClientSessionView | undefined> {
    const session = this.sessions.get(sessionId);
    return session ? toSessionView(session, this.now()) : undefined;
  }

  async revokeClient(clientId: string): Promise<number> {
    const updated = collectRevokedClientSessions(this.sessions, this.tokens, clientId);
    for (const revoked of updated) {
      for (const listener of this.revocationListeners)
        listener(revoked.clientId, revoked.sessionId);
      await this.persistSession(revoked);
    }
    return updated.length;
  }
}
