/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { embeddedPermits } from '@haus/core/hub';
import type { ClientSessionView } from '@haus/core/auth';

/** What the person of this session may do in the home, whatever the hub itself can. */
export interface HomeRights {
  /** Turn things on and off, run scenes. */
  readonly control: boolean;
  /** Favorites, names of groups and the rest of what the hub remembers about how a home looks. */
  readonly personalize: boolean;
  /** Add and remove devices, change rooms, scenes, automations and people. */
  readonly administer: boolean;
}

export const FULL_RIGHTS: HomeRights = { control: true, personalize: true, administer: true };

export const NOT_YOURS = 'Only the people who run this home can change how it looks.';
export const LOOK_ONLY = 'You are a guest in this home. You can look, but not change anything.';

const ROLES: readonly string[] = [
  'admin',
  'member',
  'guest',
  'node',
] satisfies readonly ClientSessionView['clientRole'][];
const known = (role: string | undefined): ClientSessionView['clientRole'] | undefined =>
  ROLES.includes(role ?? '') ? (role as ClientSessionView['clientRole']) : undefined;

/**
 * A hub in firmware refuses everything that its role table does not have, so a guest there only
 * looks. A full hub lets everybody in the home use it, and only its administrators change it.
 */
export function rightsOf(role: string | undefined, embedded: boolean): HomeRights {
  const administer = role === 'admin';
  if (!embedded) return { control: true, personalize: true, administer };
  return {
    control: embeddedPermits(known(role), 'POST', '/api/devices/1/command'),
    personalize: embeddedPermits(known(role), 'PATCH', '/api/preferences'),
    administer,
  };
}

export const sameRights = (a: HomeRights, b: HomeRights): boolean =>
  a.control === b.control && a.personalize === b.personalize && a.administer === b.administer;
