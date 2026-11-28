/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HapticEffect, HapticPreferences } from '../contracts.js';

/** Device command patterns, calibrated independently of the system trackpad click. */
export function hapticProfile(preferences: HapticPreferences, kind: HapticEffect) {
  if (kind === 'lock' || kind === 'unlock') {
    const locking = kind === 'lock',
      soft = preferences.style === 'soft';
    return {
      durationMs: locking ? 24 : 32,
      strength: preferences.intensity * (locking ? 1 : 0.85) * (soft ? 0.7 : 1),
      tones: locking
        ? [
            { hz: soft ? 130 : 210, amp: 0.45 },
            { hz: soft ? 190 : 340, amp: 0.55 },
          ]
        : [
            { hz: soft ? 80 : 120, amp: 0.7 },
            { hz: soft ? 130 : 190, amp: 0.3 },
          ],
    };
  }
  const powerOn = kind === 'power-on',
    detent = kind === 'detent',
    soft = preferences.style === 'soft';
  return {
    durationMs: detent ? 9 : soft ? (powerOn ? 22 : 26) : powerOn ? 14 : 17,
    strength: preferences.intensity * (detent ? 0.45 : powerOn ? 0.76 : 1) * (soft ? 0.7 : 1),
    tones: soft
      ? [{ hz: powerOn ? 72 : 95, amp: 1 }]
      : powerOn
        ? [
            { hz: 130, amp: 0.75 },
            { hz: 210, amp: 0.25 },
          ]
        : [
            { hz: 180, amp: 0.65 },
            { hz: 260, amp: 0.35 },
          ],
  };
}
