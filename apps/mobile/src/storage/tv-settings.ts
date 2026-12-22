/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createMMKV } from 'react-native-mmkv';
import type { TvSettingsStore } from '@haus/client/tv';

const KEY = 'settings';
let storage: ReturnType<typeof createMMKV> | undefined;

/** What this TV remembers about its own screen. There is nothing of the home in it. */
export const tvSettings: TvSettingsStore = {
  read: () => (storage ??= createMMKV({ id: 'haus-tv' })).getString(KEY),
  write: (value) => (storage ??= createMMKV({ id: 'haus-tv' })).set(KEY, value),
};
