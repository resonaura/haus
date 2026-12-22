/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { discoverHaOAuth, signInToHomeAssistant } from '../../auth/home-assistant-oauth';
import type { HaSession } from '../../storage/mobile-persistence';

export { createLocalHomeDiscovery as findHomes } from '../../discovery/local-home-discovery';

export const client = { clientName: 'Haus Mobile', role: 'admin' } as const;

/** Home Assistant asks for the person's name and password on a page of its own. */
export async function openHaSession(address: string): Promise<HaSession> {
  const discovered = await discoverHaOAuth(address);
  return signInToHomeAssistant(discovered, (request) =>
    request.promptAsync({ authorizationEndpoint: discovered.metadata.authorizationEndpoint }),
  );
}
