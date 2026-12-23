/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HomeInvitation } from '../../pairing/invite.js';
import type { ManagementPort } from '../config-editor.js';

export type PersonRole = 'admin' | 'member' | 'guest';

/** An app that is signed in to the home. */
export interface PersonInHome {
  readonly sessionId: string;
  readonly name: string;
  readonly role: PersonRole;
  readonly since: number;
  /** The app that asks. */
  readonly self: boolean;
}

export type OpenInvitation = Omit<HomeInvitation, 'hubUrl'> & {
  readonly role: PersonRole;
  readonly expiresAt: number;
};

const PATH = 'auth/people';
const ID = /^[\w.:-]{1,128}$/;
const pathOf = (sessionId: string): string => {
  if (!ID.test(sessionId)) throw new Error('session_not_found');
  return `${PATH}/${sessionId}`;
};

/** Who is in the home. Nothing from a hub that cannot say, or to somebody who may not know. */
export async function readPeople(
  port: ManagementPort,
): Promise<readonly PersonInHome[] | undefined> {
  try {
    const answer = await port.management<{ people?: readonly PersonInHome[] }>({
      method: 'GET',
      path: PATH,
    });
    return Array.isArray(answer?.people) ? answer.people : undefined;
  } catch (error) {
    const status = typeof error === 'object' && error !== null && Reflect.get(error, 'status');
    if (status === 403 || status === 404) return undefined;
    throw error;
  }
}

export const setPersonRole = (
  port: ManagementPort,
  sessionId: string,
  role: PersonRole,
): Promise<unknown> =>
  port.management({ method: 'POST', path: `${pathOf(sessionId)}/role`, data: { role } });

export const removePerson = (port: ManagementPort, sessionId: string): Promise<unknown> =>
  port.management({ method: 'DELETE', path: pathOf(sessionId) });

/** Opens the home for one app, which comes in with this role whatever it asks for. */
export const invitePerson = (port: ManagementPort, role: PersonRole): Promise<OpenInvitation> =>
  port.management({ method: 'POST', path: `${PATH}/invitations`, data: { role } });

/** Shuts that way in. One that somebody used, or that is over, is shut already. */
export const cancelInvitation = (port: ManagementPort, sessionId: string): Promise<unknown> =>
  port
    .management({ method: 'DELETE', path: pathOf(sessionId).replace(PATH, `${PATH}/invitations`) })
    .catch(() => undefined);
