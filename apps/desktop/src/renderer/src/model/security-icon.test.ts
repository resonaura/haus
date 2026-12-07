/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { expect, it } from 'vitest';
import { securityIcon } from '@haus/ha/view/device-state';
const state = (kind: string, value: string) => ({
  entity_id: 'binary_sensor.test',
  state: value,
  attributes: { device_class: kind },
  last_changed: '',
});
it('communicates open contacts and hazards distinctly while preserving device icons when unavailable', () => {
  for (const kind of ['door', 'window', 'motion', 'vibration', 'moisture', 'smoke', 'tamper'])
    expect(securityIcon(state(kind, 'on'))).not.toBe(securityIcon(state(kind, 'off')));
  expect(securityIcon(state('door', 'on'))).toBe('door-open');
  expect(securityIcon(state('door', 'off'))).toBe('door-closed');
  expect(securityIcon(state('door', 'unavailable'))).toBe('door-closed');
  expect(securityIcon(state('opening', 'unavailable'))).toBe('door-closed');
  expect(securityIcon(state('window', 'unavailable'))).toBe('window-closed');
  expect(securityIcon({ ...state('', 'unavailable'), entity_id: 'lock.front' })).toBe('locked');
  expect(securityIcon({ ...state('', 'unlocked'), entity_id: 'lock.front' })).toBe('unlocked');
  expect(securityIcon({ ...state('', 'triggered'), entity_id: 'alarm_control_panel.home' })).toBe(
    'alert',
  );
  expect(securityIcon({ ...state('', 'unavailable'), entity_id: 'alarm_control_panel.home' })).toBe(
    'protected',
  );
});
