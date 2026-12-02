/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  computeCircadianTarget,
  HAUS_ADAPTIVE_COMMAND_TAG,
  shouldTriggerManualOverride,
} from '../../src/optimistic/light/adaptive-lighting.js';

describe('adaptive lighting circadian scheduling & override rules', () => {
  const bounds = { minKelvin: 2200, maxKelvin: 6000, step: 100 };

  it('produces warmer Kelvin at night and cooler daylight around solar noon respecting TZ', () => {
    const night = new Date('2026-06-15T23:30:00-04:00');
    const noon = new Date('2026-06-15T13:00:00-04:00');
    const nightTarget = computeCircadianTarget(
      night,
      { enabled: true, managedBy: 'haus', timeZone: 'America/New_York' },
      bounds,
    );
    const noonTarget = computeCircadianTarget(
      noon,
      { enabled: true, managedBy: 'haus', timeZone: 'America/New_York' },
      bounds,
    );
    expect(nightTarget.phase).toBe('night');
    expect(nightTarget.kelvin).toBe(2200);
    expect(noonTarget.phase).toBe('day');
    expect(noonTarget.kelvin).toBeGreaterThanOrEqual(5500);
    expect(noonTarget.kelvin % 100).toBe(0);
  });

  it('enforces manual override only for direct external color/temp changes and ignores internal echoes', () => {
    expect(
      shouldTriggerManualOverride({
        sourceTag: HAUS_ADAPTIVE_COMMAND_TAG,
        intent: 'temperature',
      }),
    ).toBe('keep');
    expect(shouldTriggerManualOverride({ intent: 'temperature' })).toBe('override');
    expect(shouldTriggerManualOverride({ intent: 'color' })).toBe('override');
    expect(shouldTriggerManualOverride({ intent: 'brightness' })).toBe('keep');
    expect(shouldTriggerManualOverride({ previousIsOn: false, nextIsOn: true })).toBe('clear');
  });
});
