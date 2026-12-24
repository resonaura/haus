/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { rightsOf } from '@haus/host/home/rights';
import { HubHome, type HubApi, type HubHomePort } from '@haus/host/hub/home';
import { HubBrandIconsClient } from '@haus/host/hub/management/hub-brand-icons';
import type { HomeSource, HomeSourcePorts } from './controller.js';
import { createHubServersPort } from './servers.js';

export type { HubApi };

/** What the last seen home consists of, besides its states. */
const REMEMBERED = [
  'get_config',
  'get_services',
  'auth/current_user',
  'config/area_registry/list',
  'config/device_registry/list',
  'config/entity_registry/list',
] as const;

export type HubSourceOptions = Omit<HubHomePort, 'emit' | 'homeCache'>;

/** A home on a Haus Hub, over whatever signed-in connection the platform has. */
export const hubSource =
  (options: HubSourceOptions) =>
  ({ emit, homeCache }: HomeSourcePorts): HomeSource => {
    const home = new HubHome({ ...options, emit, homeCache });
    let remembered = false;
    return {
      async refresh(force) {
        await home.refresh(force);
        if (remembered) return;
        remembered = true;
        // States and changes are recorded as they come. These parts are asked for once.
        await Promise.all(REMEMBERED.map((type) => home.request({ type }).catch(() => undefined)));
      },
      current: () => home.current(),
      rights: () => rightsOf(home.role, options.embedded?.() ?? false),
      request: (message) => home.request(message),
      management: (input) => home.management(input),
      readPreferences: () => home.readPreferences(),
      writePreferences: (revision, patch) => home.writePreferences(revision, patch),
      applyLiveStateChanges: (changes) => home.applyLiveStateChanges(changes),
      reset() {
        remembered = false;
        home.reset();
      },
      icons: new HubBrandIconsClient(options.api, emit),
      servers: createHubServersPort(
        <T>(path: string, init?: Parameters<HubApi>[1]) => options.api(path, init) as Promise<T>,
      ),
    };
  };
