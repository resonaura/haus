/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { requireOptionalNativeModule } from 'expo';
import type { AssistDevice } from '@haus/client/assist';
import { nitroAvailable } from '../nitro';

const MODULES = ['ExpoBattery', 'ExpoNetwork'];

/**
 * What this phone or tablet can do for a hub. Nothing in Expo Go and in a development build that is
 * older than these modules: loading their packages there would stop the app.
 */
export function assistDevice(hubUrl: () => string | undefined): AssistDevice | undefined {
  if (!nitroAvailable() || !MODULES.every((name) => requireOptionalNativeModule(name) !== null))
    return undefined;
  const { openAssistDevice } = require('./device') as typeof import('./device');
  return openAssistDevice(hubUrl);
}
