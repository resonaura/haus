/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { TurboModuleRegistry } from 'react-native';

/**
 * Whether the installed binary contains NitroModules. Check this before loading any Nitro package:
 * they throw while evaluating, and Metro reports that as a fatal error even inside a caught
 * `import()`.
 */
export function nitroAvailable(): boolean {
  return TurboModuleRegistry.get('NitroModules') !== null;
}
