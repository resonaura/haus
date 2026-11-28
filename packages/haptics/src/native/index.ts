/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as ExpoHaptics from 'expo-haptics';
import { HapticController } from '../controller.js';
import {
  DEFAULT_HAPTICS,
  parseHapticPreferences,
  type HapticPreferences,
  type VibrationEffect,
} from '../contracts.js';
import { nativeHapticBackend, nativeHapticControls } from './backend.js';
export { nativeHapticBackend } from './backend.js';

export interface NativeVibrationDriver {
  play(effect: VibrationEffect): Promise<boolean>;
  cancel(): void;
}

export function openNativeHaptics(options: {
  platform: string;
  read: () => string | undefined;
  write: (value: string) => void | Promise<void>;
  active: () => boolean;
  vibration?: NativeVibrationDriver;
  androidApi?: number;
}): HapticController {
  let preferences: HapticPreferences = DEFAULT_HAPTICS,
    invalid = false;
  try {
    const source = options.read();
    if (source !== undefined) {
      if (source.length > 4096) throw new Error('Invalid haptic settings.');
      preferences = parseHapticPreferences(JSON.parse(source));
    }
  } catch {
    preferences = { ...DEFAULT_HAPTICS, enabled: false };
    invalid = true;
  }
  const port = new HapticController(
    preferences,
    async (next) => {
      await options.write(JSON.stringify(next));
    },
    options.active,
    () => nativeHapticBackend(options.platform, ExpoHaptics, options.vibration, options.androidApi),
    undefined,
    undefined,
    nativeHapticControls(options.platform),
  );
  if (invalid) port.reportSetupFailure();
  else port.probe();
  return port;
}

export { androidVibrationDriver } from './vibration.js';
