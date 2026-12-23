/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { fetch as expoFetch } from 'expo/fetch';
import { openNativeLiveSocket } from '@haus/client/session';
import { mobileTransport } from '../auth/transport';
import { MobileHubSessionManager } from '../auth/hub-session';
import { openMobileHa } from '../home/ha';
import { DeviceHomes } from '../home/homes';
import { openMobileHub } from '../home/hub';
import { localLights } from '../home/local';
import type { MobilePlatform } from '../home/runtime';
import { mobilePersistence, secureStore } from '../storage/native-persistence';
import { SavedHomes } from '../storage/saved-homes';
import { assistDevice } from './assist';
import { client, findHomes, openHaSession } from './entrance';
import { surfaceDevice } from './surface';
import { wristRadio } from './wrist';

/** Keychain, encrypted storage, sockets and discovery of a real phone, tablet or TV. */
export function createNativePlatform(): MobilePlatform {
  const managerFor = (storage: typeof mobilePersistence, ended?: () => void) =>
    new MobileHubSessionManager({
      storage,
      client,
      pinned: mobileTransport,
      emit: ({ status, session }) => {
        if (status === 'reauth-required' && !session) ended?.();
      },
    });
  const homes = new DeviceHomes({
    saved: new SavedHomes(secureStore),
    storageFor: (id) => (id === 'first' ? mobilePersistence : mobilePersistence.forHome(id)),
    managerFor,
    openHub: async (manager, storage, name) =>
      openMobileHub(manager, name, {
        openLiveSocket: openNativeLiveSocket,
        assist: assistDevice,
        fetchFn: (url, init) => expoFetch(url, init),
        // Without storage the home still works; it only starts empty next time.
        persistence: await storage.openKeyValuePersistence().catch(() => undefined),
      }),
    openHa: (session, storage) =>
      openMobileHa(session, {
        storage,
        fetchFn: (url, init) => expoFetch(String(url), init as Parameters<typeof expoFetch>[1]),
      }),
  });

  const wrist = wristRadio();
  const surface = surfaceDevice();
  return {
    localLights,
    ...(wrist ? { wrist } : {}),
    ...(surface ? { surface } : {}),
    // A hub without Wi-Fi belongs to no home yet, so nothing of a session is near it.
    provisionWifi: (...details) => managerFor(mobilePersistence).provisionWifi(...details),
    homes,
    signInToHa: async (address) => homes.addHa(await openHaSession(address)),
    discover: (explicitHa) => findHomes({ explicitHa }),
  };
}
