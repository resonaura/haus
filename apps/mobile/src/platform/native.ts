/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { fetch as expoFetch } from 'expo/fetch';
import { openNativeLiveSocket } from '@haus/client/session';
import { mobileTransport } from '../auth/transport';
import { discoverHaOAuth, signInToHomeAssistant } from '../auth/home-assistant-oauth';
import { MobileHubSessionManager } from '../auth/hub-session';
import { createLocalHomeDiscovery } from '../discovery/local-home-discovery';
import { openMobileHa } from '../home/ha';
import { openMobileHub } from '../home/hub';
import { localLights } from '../home/local';
import type { MobileHome } from '../home/contract';
import type { MobilePlatform } from '../home/runtime';
import { mobilePersistence } from '../storage/native-persistence';
import type { HaSession } from '../storage/mobile-persistence';

/** Keychain, encrypted storage, sockets and discovery of a real iOS or Android device. */
export function createNativePlatform(): MobilePlatform {
  const manager = new MobileHubSessionManager({
    storage: mobilePersistence,
    pinned: mobileTransport,
  });

  const openHub = async (name?: string): Promise<MobileHome> =>
    openMobileHub(manager, name, {
      openLiveSocket: openNativeLiveSocket,
      fetchFn: (url, init) => expoFetch(url, init),
      // Without storage the home still works; it only starts empty next time.
      persistence: await mobilePersistence.openKeyValuePersistence().catch(() => undefined),
    });
  const openHa = (session: HaSession) =>
    openMobileHa(session, {
      storage: mobilePersistence,
      fetchFn: (url, init) => expoFetch(String(url), init as Parameters<typeof expoFetch>[1]),
    });

  return {
    localLights,
    provisionWifi: (...details) => manager.provisionWifi(...details),
    async resume() {
      await manager.resume();
      // A hub that is away keeps its session: the home opens from memory and waits for it.
      if (manager.bearer() && manager.status !== 'reauth-required') return openHub();
      const saved = await mobilePersistence.loadSession();
      return saved ? openHa(saved) : undefined;
    },
    async pair(address, code, members) {
      const { hubName } = await manager.pairWithHub(address, code?.trim() || undefined, members);
      await mobilePersistence.clearSession();
      return openHub(hubName);
    },
    cancelPairing: () => manager.cancelPairing(),
    async signInToHa(address) {
      const discovered = await discoverHaOAuth(address);
      const session = await signInToHomeAssistant(discovered, (request) =>
        request.promptAsync({ authorizationEndpoint: discovered.metadata.authorizationEndpoint }),
      );
      await mobilePersistence.saveSession(session);
      return openHa(session);
    },
    discover: (explicitHa) => createLocalHomeDiscovery({ explicitHa }),
  };
}
