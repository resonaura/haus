/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HaSession } from '../../storage/mobile-persistence';

/** Everybody in the room holds the remote, so a TV does not ask for the rights of its owner. */
export const client = { clientName: 'Haus TV', role: 'member' } as const;

/** A TV has no browser for the page of Home Assistant. A hub lets it in with a code. */
export async function openHaSession(): Promise<HaSession> {
  throw new Error('A TV cannot sign in to Home Assistant. Connect it to a Haus hub.');
}
