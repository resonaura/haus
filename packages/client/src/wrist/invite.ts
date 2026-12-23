/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Lets a watch reach the hub by itself, for when the phone is not near. The watch gets a session
 * of its own, with its own name among the devices of the home, so it can be thrown out alone. The
 * phone asks the hub for it and hands over a grant that works once. Its own session stays here.
 */

import { asRecord } from '@haus/core/transport';
import type { ClientRole, PairingGrant } from '@haus/core/pairing';
import { WRIST_SCHEMA, type WristWatch } from '@haus/core/wrist';

export interface WristInvitation {
  readonly schema: number;
  readonly hubUrl: string;
  readonly grant: PairingGrant;
}

/** One request with the session of this phone. */
export type WristInviteApi = (
  path: string,
  init?: { readonly method?: string; readonly body?: unknown },
) => Promise<unknown>;

export interface WristInviteOptions {
  readonly hubUrl: string;
  readonly role: ClientRole | undefined;
  readonly watch: Pick<WristWatch, 'id' | 'name'>;
  /** The code that the people who run the home see. They themselves need none. */
  readonly code?: string;
}

export class WristInviter {
  /** The attempt that waits for a code. */
  private waiting?: string;

  constructor(private readonly api: WristInviteApi) {}

  /** The invitation, or nothing while a code is missing. */
  async invite({
    hubUrl,
    role,
    watch,
    code,
  }: WristInviteOptions): Promise<WristInvitation | undefined> {
    let sessionId = this.waiting;
    let challengeCode = code;
    this.waiting = undefined;
    if (!sessionId || !code) {
      const offer = asRecord(await this.api('/api/auth/challenge', { method: 'POST', body: {} }));
      if (typeof offer?.sessionId !== 'string') throw new Error('wrist_invite_refused');
      sessionId = offer.sessionId;
      challengeCode = typeof offer.challengeCode === 'string' ? offer.challengeCode : undefined;
      if (!challengeCode) {
        this.waiting = sessionId;
        return undefined;
      }
    }
    const confirmed = await this.api('/api/auth/confirm', {
      method: 'POST',
      body: {
        sessionId,
        challengeCode,
        client: {
          clientId: watch.id,
          clientName: watch.name,
          // A watch lies on tables. It uses the home and does not run it, whoever wears it.
          role: role === 'guest' ? 'guest' : 'member',
        },
      },
    });
    const grant = asRecord(asRecord(confirmed)?.grant);
    if (typeof grant?.grantId !== 'string') throw new Error('wrist_invite_refused');
    const text = (key: string) => String(grant[key] ?? '');
    return {
      schema: WRIST_SCHEMA,
      hubUrl: hubUrl.replace(/\/+$/, ''),
      grant: {
        grantId: grant.grantId,
        hubId: text('hubId'),
        homeId: text('homeId'),
        clientId: text('clientId'),
        clientRole: grant.clientRole === 'guest' ? 'guest' : 'member',
        clientName: text('clientName'),
        issuedAt: Number(grant.issuedAt),
        revoked: false,
      },
    };
  }
}
