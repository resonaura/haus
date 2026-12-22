/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { LocalDiscoveryTask } from '../../discovery/local-home-discovery';

export { client, openHaSession } from './refused';

/** The Bonjour library is not built for tvOS. The address of the hub is entered there. */
export function findHomes(): LocalDiscoveryTask {
  return {
    result: Promise.resolve({ status: 'unavailable', servers: [] }),
    cancel: () => undefined,
  };
}
