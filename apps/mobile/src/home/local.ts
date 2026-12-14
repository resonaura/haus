/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { AppState } from 'react-native';
import { fetch as nativeFetch } from 'expo/fetch';
import type { LocalPort } from '@haus/core/device';
import { mobilePersistence } from '../storage/native-persistence';

export const localLights: LocalPort = {
  request: (url, init) => nativeFetch(url, init),
  loadAddress: () => mobilePersistence.localLightAddress(),
  saveAddress: async (ip) => {
    await mobilePersistence.localLightAddress(ip);
  },
  foreground: () => AppState.currentState === 'active',
  subscribeActivity: (setActive) => {
    const subscription = AppState.addEventListener('change', (state) =>
      setActive(state === 'active'),
    );
    return () => subscription.remove();
  },
};
