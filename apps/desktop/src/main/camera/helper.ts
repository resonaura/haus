/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { HausHelper } from '../helper.js';
import type { HelperConnectionPort } from '../hub/router.js';

/** Pin a camera owner to one authenticated home; cached credentials can retire that home only. */
export function createCameraHelper(connection: HelperConnectionPort, hub: string): HausHelper {
  const check = () => {
    if (connection.credentialScope !== hub && connection.serverUrl !== hub)
      throw new Error('The connected home changed.');
  };
  return new HausHelper({
    isHub: connection.isHub,
    serverUrl: hub,
    credentialScope: hub,
    get connected() {
      return connection.connected && connection.serverUrl === hub;
    },
    async addonSurface(slug) {
      check();
      const surface = await connection.addonSurface(slug);
      check();
      return surface;
    },
    request(message) {
      check();
      return connection.request(message);
    },
  });
}
