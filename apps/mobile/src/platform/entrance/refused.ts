/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HaSession } from '../../storage/mobile-persistence';

/** A TV has no browser for the page of Home Assistant. A hub lets it in with a code. */
export async function openHaSession(): Promise<HaSession> {
  throw new Error('A TV cannot sign in to Home Assistant. Connect it to a Haus hub.');
}
