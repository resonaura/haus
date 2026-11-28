/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { withHapticFeedback } from '../src/primitives/activation.js';
import { DEFAULT_HAPTICS, type HapticPort } from '@haus/haptics';

it('only tags explicit power/lock commands and preserves quiet navigation, keyboard and synthetic actions', () => {
  const perform = vi.fn(),
    act = vi.fn();
  const port: HapticPort = {
    perform,
    getSnapshot: () => ({
      preferences: DEFAULT_HAPTICS,
      capability: 'unsupported',
      description: 'Fixture',
    }),
    subscribe: () => () => undefined,
    update: async () => undefined,
  };
  for (const source of ['keyboard', 'programmatic'] as const)
    withHapticFeedback({ onActivate: act, deviceAction: 'on' }, port).onActivate?.({ source });
  withHapticFeedback({ onActivate: act }, port).onActivate?.({ source: 'pointer' });
  withHapticFeedback({ onActivate: act, deviceAction: 'off', disabled: true }, port).onActivate?.({
    source: 'pointer',
  });
  expect(perform).not.toHaveBeenCalled();
  for (const deviceAction of ['on', 'off', 'lock', 'unlock'] as const)
    withHapticFeedback({ onActivate: act, deviceAction }, port).onActivate?.({ source: 'pointer' });
  expect(perform.mock.calls).toEqual([
    ['power-on', 'pointer'],
    ['power-off', 'pointer'],
    ['lock', 'pointer'],
    ['unlock', 'pointer'],
  ]);
  withHapticFeedback({ onActivate: act, deviceAction: 'on' }, port).onActivate?.({
    source: 'touch',
  });
  expect(perform).toHaveBeenLastCalledWith('power-on', 'touch');
  expect(act).toHaveBeenCalledTimes(9);
});
