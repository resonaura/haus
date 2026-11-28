/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { requireOptionalNativeModule } from 'expo';
import { parseVibrationEffect } from '../vibration.js';
import type { NativeVibrationDriver } from './index.js';

interface VibrationModule {
  playPreset(preset: string): boolean;
  playWaveform(durations: number[], amplitudes: number[]): boolean;
  cancel(): void;
}

export function androidVibrationDriver(): NativeVibrationDriver | undefined {
  const module = requireOptionalNativeModule<VibrationModule>('HausVibration');
  if (!module) return undefined;
  return {
    async play(input) {
      const effect = parseVibrationEffect(input);
      return effect.type === 'preset'
        ? module.playPreset(effect.preset)
        : module.playWaveform(
            effect.segments.map((s) => s.durationMs),
            effect.segments.map((s) => Math.round(s.amplitude * 255)),
          );
    },
    cancel: () => module.cancel(),
  };
}
