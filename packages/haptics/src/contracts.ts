/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface HapticPreferences {
  readonly enabled: boolean;
  readonly detents: boolean;
  readonly activation: boolean;
  readonly intensity: number;
  readonly delayMs: number;
  readonly style: 'relay' | 'soft';
}
export interface HapticState {
  readonly preferences: HapticPreferences;
  readonly capability: 'available' | 'unsupported' | 'denied' | 'failed';
  readonly description: string;
  readonly controls?: {
    readonly input: 'trackpad' | 'touch';
    readonly intensity: boolean;
    readonly delay: boolean;
    readonly profiles: boolean;
  };
}
export type HapticInput = 'pointer' | 'touch' | 'keyboard' | 'programmatic';
export type HapticEffect = 'detent' | 'power-on' | 'power-off' | 'lock' | 'unlock';
export type DeviceHapticAction = 'on' | 'off' | 'lock' | 'unlock';
export function deviceHapticEffect(action: DeviceHapticAction): HapticEffect {
  return action === 'on' ? 'power-on' : action === 'off' ? 'power-off' : action;
}
export function powerHapticAction(state: string, allowed = true): DeviceHapticAction | undefined {
  return allowed ? (state === 'on' ? 'off' : state === 'off' ? 'on' : undefined) : undefined;
}
export interface HapticPort {
  perform(kind: HapticEffect, input?: HapticInput): void;
  vibrate?(effect: VibrationEffect): Promise<boolean>;
  getSnapshot(): HapticState;
  subscribe(listener: () => void): () => void;
  update(preferences: HapticPreferences): Promise<void>;
}
export type VibrationEffect =
  | { readonly type: 'preset'; readonly preset: 'click' | 'double-click' | 'tick' | 'heavy-click' }
  | {
      readonly type: 'waveform';
      readonly segments: readonly { readonly durationMs: number; readonly amplitude: number }[];
    };
export const DEFAULT_HAPTICS: HapticPreferences = Object.freeze({
  enabled: true,
  detents: true,
  activation: true,
  intensity: 0.3,
  delayMs: 18,
  style: 'relay',
});

export function parseHapticPreferences(value: unknown): HapticPreferences {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid haptic settings.');
  const { enabled, detents, activation, intensity, delayMs, style } = value as Record<
    string,
    unknown
  >;
  if (
    typeof enabled !== 'boolean' ||
    typeof detents !== 'boolean' ||
    typeof activation !== 'boolean' ||
    typeof intensity !== 'number' ||
    !Number.isFinite(intensity) ||
    intensity < 0.05 ||
    intensity > 0.7 ||
    typeof delayMs !== 'number' ||
    !Number.isInteger(delayMs) ||
    delayMs < 0 ||
    delayMs > 60 ||
    (style !== 'relay' && style !== 'soft')
  )
    throw new Error('Invalid haptic settings.');
  return Object.freeze({ enabled, detents, activation, intensity, delayMs, style });
}

/** Bundled in both clients so standalone executables retain the upstream license. */
export const NOSPEAKER_NOTICE =
  'nospeaker — https://github.com/os6/nospeaker\nReference: 390da3e7cc395727fb02870267dc661ba08bd0f3\n\nMIT License\n\nCopyright (c) 2026 Cody Collier\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n';
