/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Lets a watch reach the hub by itself, for when the phone is not near. The watch gets a session
 * of its own, with its own name among the devices of the home, so it can be thrown out alone. The
 * phone asks the hub for it and hands over a grant that works once. Its own session stays here.
 */

import type { ClientRole, PairingGrant } from '@haus/core/pairing';
import { asRecord } from '@haus/core';
import { WRIST_SCHEMA } from '@haus/core/wrist';

export interface WristInvitation {
  readonly schema: number;
  readonly hubUrl: string;
  readonly grant: PairingGrant;
}

export interface WristInviteOptions {
  /** One request with the session of this phone. */
  readonly api: (
    path: string,
    init?: { readonly method?: string; readonly body?: unknown },
  ) => Promise<unknown>;
  readonly hubUrl: string;
  readonly role: ClientRole | undefined;
  readonly watch: { readonly id: string; readonly name: string };
  /** The code that the people who run the home see, asked for when this person is not one of them. */
  readonly askCode: () => Promise<string | undefined>;
}

/** Invites a watch, or gives nothing when the person has no code. */
export async function inviteWatch({
  api,
  hubUrl,
  role,
  watch,
  askCode,
}: WristInviteOptions): Promise<WristInvitation | undefined> {
  const offer = asRecord(await api('/api/auth/challenge', { method: 'POST', body: {} }));
  const sessionId = offer?.sessionId;
  if (typeof sessionId !== 'string') throw new Error('wrist_invite_refused');
  const challengeCode =
    typeof offer?.challengeCode === 'string' ? offer.challengeCode : await askCode();
  if (!challengeCode) return undefined;
  const confirmed = await api('/api/auth/confirm', {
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
  if (!grant || typeof grant.grantId !== 'string') throw new Error('wrist_invite_refused');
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
