/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { Configuration } from 'react-native-mmkv';
import { nitroAvailable } from '../platform/nitro';
import { createStoreOpener } from './store';

export const openMmkv = createStoreOpener<Configuration>({
  available: nitroAvailable,
  openNative: (options) => {
    // Evaluating react-native-mmkv throws without NitroModules, so load it after the check.
    const { createMMKV } = require('react-native-mmkv') as typeof import('react-native-mmkv');
    return createMMKV(options);
  },
  warn: (message) => console.warn(message),
});
