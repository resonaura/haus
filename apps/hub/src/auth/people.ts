/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ClientSession } from '@haus/core/auth';
import type { ClientRole } from '@haus/core/pairing';

/** The roles that a person can have. The rest of the hubs have one of their own. */
export type PersonRole = Exclude<ClientRole, 'node'>;

/** An app that is signed in, and as what. */
export interface SignedIn {
  readonly sessionId: string;
  readonly name: string;
  readonly role: PersonRole;
  readonly since: number;
  readonly expiresAt: number;
}

export interface PeoplePort {
  readonly sessions: Map<string, ClientSession>;
  readonly now: () => number;
  readonly persist: (session: ClientSession) => Promise<void>;
  readonly signOut: (sessionId: string) => Promise<boolean>;
}

const ROLES: ReadonlySet<string> = new Set<PersonRole>(['admin', 'member', 'guest']);
export const isPersonRole = (role: unknown): role is PersonRole =>
  typeof role === 'string' && ROLES.has(role);

/** Of no person: what the operator gave the hub itself. It cannot be taken away from an app. */
const OWN_TOKEN = 'configured-api-client';

/** Who is in the home, what each may do, and as what the next one comes in. */
export class HomePeople {
  private readonly invited = new Map<string, PersonRole>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly port: PeoplePort) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  list(): readonly SignedIn[] {
    return this.present().map((session) => ({
      sessionId: session.sessionId,
      name: session.clientName,
      role: isPersonRole(session.clientRole) ? session.clientRole : 'guest',
      since: session.issuedAt,
      expiresAt: session.expiresAt,
    }));
  }

  /** The role of a session now. */
  current(sessionId: string): ClientRole | undefined {
    return this.port.sessions.get(sessionId)?.clientRole;
  }

  async setRole(sessionId: string, role: PersonRole): Promise<void> {
    const session = this.find(sessionId);
    if (session.clientRole === role) return;
    if (role !== 'admin') this.keepOneAdministrator(session);
    const next: ClientSession = { ...session, clientRole: role };
    this.port.sessions.set(sessionId, next);
    await this.port.persist(next);
    this.changed();
  }

  async remove(sessionId: string): Promise<void> {
    this.keepOneAdministrator(this.find(sessionId));
    await this.port.signOut(sessionId);
    this.changed();
  }

  /** Whoever comes in with this challenge has this role, whatever they ask for. */
  invite(challengeId: string, role: PersonRole): void {
    this.invited.set(challengeId, role);
  }

  roleOf(challengeId: string): PersonRole | undefined {
    const role = this.invited.get(challengeId);
    this.invited.delete(challengeId);
    return role;
  }

  private present(): ClientSession[] {
    const now = this.port.now();
    return [...this.port.sessions.values()].filter(
      ({ revoked, expiresAt, clientRole, clientId }) =>
        !revoked && expiresAt > now && clientRole !== 'node' && clientId !== OWN_TOKEN,
    );
  }

  private find(sessionId: string): ClientSession {
    const session = this.present().find((item) => item.sessionId === sessionId);
    if (!session) throw new Error('session_not_found');
    return session;
  }

  /** A home without an administrator is given to the first one who asks. */
  private keepOneAdministrator(leaving: ClientSession): void {
    if (leaving.clientRole !== 'admin') return;
    const others = this.present().some(
      ({ clientRole, sessionId }) => clientRole === 'admin' && sessionId !== leaving.sessionId,
    );
    if (!others) throw new Error('last_administrator');
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
