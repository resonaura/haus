/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { DEFAULT_HAPTICS, deviceHapticEffect, powerHapticAction } from '../../src/contracts.js';
import { hapticProfile } from '../../src/desktop/profile.js';

it('keeps command direction while using the corrected on/off relay patterns', () => {
  expect(powerHapticAction('off')).toBe('on');
  expect(powerHapticAction('on')).toBe('off');
  expect(powerHapticAction('unavailable')).toBeUndefined();
  expect(powerHapticAction('off', false)).toBeUndefined();
  const on = hapticProfile(DEFAULT_HAPTICS, deviceHapticEffect('on'));
  const off = hapticProfile(DEFAULT_HAPTICS, deviceHapticEffect('off'));
  expect(on).toEqual({
    durationMs: 14,
    strength: 0.3 * 0.76,
    tones: [
      { hz: 130, amp: 0.75 },
      { hz: 210, amp: 0.25 },
    ],
  });
  expect(off).toEqual({
    durationMs: 17,
    strength: 0.3,
    tones: [
      { hz: 180, amp: 0.65 },
      { hz: 260, amp: 0.35 },
    ],
  });
  expect(hapticProfile({ ...DEFAULT_HAPTICS, style: 'soft' }, 'power-on').durationMs).toBe(22);
  expect(hapticProfile({ ...DEFAULT_HAPTICS, style: 'soft' }, 'power-off').durationMs).toBe(26);
});
