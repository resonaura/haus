/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import type * as Expo from 'expo-haptics';
import { nativeHapticBackend } from '../src/native/backend.js';
import { HapticController } from '../src/controller.js';
import { DEFAULT_HAPTICS } from '../src/contracts.js';
import { parseVibrationEffect } from '../src/vibration.js';

// Enum spellings are the SDK 58 wire values; injected APIs never actuate physical hardware.
const api = {
  AndroidHaptics: {
    Segment_Frequent_Tick: 'segment-frequent-tick',
    Clock_Tick: 'clock-tick',
    Context_Click: 'context-click',
    Keyboard_Release: 'keyboard-release',
    Long_Press: 'long-press',
    Virtual_Key_Release: 'virtual-key-release',
    Virtual_Key: 'virtual-key',
    Toggle_On: 'toggle-on',
    Toggle_Off: 'toggle-off',
    Confirm: 'confirm',
    Gesture_End: 'gesture-end',
  },
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Rigid: 'rigid',
    Soft: 'soft',
  },
  selectionAsync: vi.fn(async () => undefined),
  impactAsync: vi.fn(async (_style: string) => undefined),
  performAndroidHapticsAsync: vi.fn(async (_effect: string) => undefined),
};
// Only enum members used by the adapter are needed in this fixture.
const injected = api as Pick<
  typeof Expo,
  | 'AndroidHaptics'
  | 'ImpactFeedbackStyle'
  | 'selectionAsync'
  | 'impactAsync'
  | 'performAndroidHapticsAsync'
>;

it('routes Android on/off/detents through vendor-calibrated system semantics and falls back from unsupported presets', async () => {
  const vibration = {
    play: vi.fn(async (_effect: import('../src/contracts.js').VibrationEffect) => false),
    cancel: vi.fn(),
  };
  const backend = nativeHapticBackend('android', injected, vibration, 34);
  expect(backend.claimInput('pointer')).toBe(false);
  expect(backend.claimInput('touch')).toBe(true);
  for (const kind of ['power-on', 'power-off', 'detent', 'lock', 'unlock'] as const)
    await backend.pulse(DEFAULT_HAPTICS, kind);
  expect(api.performAndroidHapticsAsync.mock.calls.map((args) => args[0])).toEqual([
    'toggle-on',
    'toggle-off',
    'segment-frequent-tick',
    'confirm',
    'gesture-end',
  ]);
  expect(vibration.play.mock.calls).toEqual([
    [{ type: 'preset', preset: 'heavy-click' }],
    [{ type: 'preset', preset: 'double-click' }],
  ]);
  backend.close();
  expect(vibration.cancel).toHaveBeenCalledOnce();
  expect(await backend.pulse(DEFAULT_HAPTICS, 'lock')).toBe(false);
});

it('maps iPhone actions to distinct Taptic Engine styles without device-delay or pretend intensity controls', async () => {
  api.impactAsync.mockClear();
  api.selectionAsync.mockClear();
  const backend = nativeHapticBackend('ios', injected);
  for (const kind of ['power-on', 'power-off', 'lock', 'unlock', 'detent'] as const)
    await backend.pulse(DEFAULT_HAPTICS, kind);
  expect(api.impactAsync.mock.calls.map((args) => args[0])).toEqual([
    'rigid',
    'soft',
    'heavy',
    'medium',
  ]);
  expect(api.selectionAsync).toHaveBeenCalledOnce();
  expect(backend.controls).toMatchObject({ input: 'touch', intensity: false, delay: false });
  expect(nativeHapticBackend('web', injected).capability).toBe('unsupported');
});

it('bounds waveform duration/amplitude, preserves pauses and rejects repeating or malformed payloads', () => {
  expect(
    parseVibrationEffect({
      type: 'waveform',
      segments: [
        { durationMs: 10, amplitude: 0.5 },
        { durationMs: 20, amplitude: 0 },
      ],
    }),
  ).toEqual({
    type: 'waveform',
    segments: [
      { durationMs: 10, amplitude: 0.5 },
      { durationMs: 20, amplitude: 0 },
    ],
  });
  for (const effect of [
    { type: 'preset', preset: 'alarm' },
    { type: 'waveform', segments: [] },
    { type: 'waveform', segments: [{ durationMs: 501, amplitude: 1 }] },
    {
      type: 'waveform',
      segments: Array.from({ length: 3 }, () => ({ durationMs: 250, amplitude: 1 })),
    },
    { type: 'waveform', segments: [{ durationMs: 10, amplitude: NaN }] },
    { type: 'waveform', segments: [{ durationMs: 10, amplitude: 0 }] },
  ])
    expect(() => parseVibrationEffect(effect)).toThrow();
});

it('serializes asynchronous native pulses, drops duplicate sources and recovers after rejection', async () => {
  let reject: (error: Error) => void = () => {
    throw new Error('No pulse');
  };
  let at = 100;
  const backend = {
    capability: 'available' as const,
    description: 'Fixture',
    claimInput: () => true,
    pulse: vi.fn(
      () =>
        new Promise<boolean>((_resolve, fail) => {
          reject = fail;
        }),
    ),
    close: vi.fn(),
  };
  const port = new HapticController(
    DEFAULT_HAPTICS,
    async () => undefined,
    () => true,
    () => backend,
    undefined,
    () => at,
  );
  port.perform('detent');
  at += 40;
  port.perform('detent');
  expect(backend.pulse).toHaveBeenCalledOnce();
  reject(new Error('Device gone'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(port.getSnapshot().capability).toBe('failed');
  expect(backend.close).toHaveBeenCalledOnce();
  port.close();
});

it('uses supported Android constants on older releases and cancels a pending preset fallback on blur', async () => {
  api.performAndroidHapticsAsync.mockClear();
  const legacy = nativeHapticBackend('android', injected, undefined, 28);
  for (const kind of ['detent', 'power-on', 'power-off', 'lock', 'unlock'] as const)
    await legacy.pulse(DEFAULT_HAPTICS, kind);
  expect(api.performAndroidHapticsAsync.mock.calls.map((args) => args[0])).toEqual([
    'clock-tick',
    'context-click',
    'keyboard-release',
    'long-press',
    'virtual-key-release',
  ]);
  let resolve: (value: boolean) => void = () => {
    throw new Error('No pending preset');
  };
  const backend = nativeHapticBackend(
    'android',
    injected,
    {
      play: () =>
        new Promise((done) => {
          resolve = done;
        }),
      cancel: vi.fn(),
    },
    34,
  );
  api.performAndroidHapticsAsync.mockClear();
  const pulse = backend.pulse(DEFAULT_HAPTICS, 'lock');
  backend.cancel?.();
  resolve(false);
  await pulse;
  expect(api.performAndroidHapticsAsync).not.toHaveBeenCalled();
  backend.close();
});
