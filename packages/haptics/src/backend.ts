/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type {
  HapticEffect,
  HapticPreferences,
  HapticState,
  HapticInput,
  VibrationEffect,
} from './contracts.js';

export interface HapticBackend {
  readonly capability: HapticState['capability'];
  readonly description: string;
  readonly controls?: HapticState['controls'];
  claimInput(input?: HapticInput): boolean;
  pulse(preferences: HapticPreferences, kind: HapticEffect): boolean | Promise<boolean>;
  vibrate?(effect: VibrationEffect): Promise<boolean>;
  cancel?(): void;
  close(): void;
}

export function unavailable(
  description: string,
  capability: HapticState['capability'] = 'unsupported',
): HapticBackend {
  return {
    capability,
    description,
    claimInput: () => false,
    pulse: () => false,
    close: () => undefined,
  };
}
