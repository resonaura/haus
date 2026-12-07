/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { expect, it } from 'vitest';
import { validateHelperRequest } from '@haus/ha/helper-request';
import { defaults, sanitizePreferences } from '@haus/core/preferences';
import { changedPreferences, sharedPreferences } from '@haus/ha/view/settings/shared';
it('follows system appearance by default and keeps deliberate light/dark choices', () => {
  expect(defaults.theme).toBe('system');
  expect(sanitizePreferences({}).theme).toBe('system');
  expect(sanitizePreferences({ theme: 'invalid' }).theme).toBe('system');
  expect(sanitizePreferences({ theme: 'light' }).theme).toBe('light');
  expect(sanitizePreferences({ theme: 'dark' }).theme).toBe('dark');
});

it('preserves server identity and room assignments in shared home settings', () => {
  const next = sanitizePreferences({
    serverDevices: {
      main: { name: ' Miku ', areaId: 'narnia', password: 'discard' },
      laptop: { name: 'Black Laptop', areaId: '' },
      invalid: null,
    },
  });
  expect(next.serverDevices).toEqual({
    main: { name: 'Miku', areaId: 'narnia' },
    laptop: { name: 'Black Laptop', areaId: '' },
  });
  expect(changedPreferences(sharedPreferences(defaults), sharedPreferences(next))).toEqual({
    serverDevices: next.serverDevices,
  });
  expect(sanitizePreferences({ serverDevices: [] }).serverDevices).toEqual({});
});

it('keeps distinct server app and Home View visibility alongside identity preferences', () => {
  const next = sanitizePreferences({
    serverDevices: {
      main: { name: 'Miku', areaId: 'narnia', favorite: true, homeHidden: true, appHidden: true },
      laptop: { name: 'Black Laptop', favorite: false, homeHidden: false, appHidden: false },
      invalid: { appHidden: 'true', homeHidden: 1 },
    },
  });
  expect(next.serverDevices).toEqual({
    main: { name: 'Miku', areaId: 'narnia', favorite: true, homeHidden: true, appHidden: true },
    laptop: { name: 'Black Laptop' },
    invalid: {},
  });
  expect(sharedPreferences(next).serverDevices).toEqual(next.serverDevices);
});

it('synchronizes server icon overrides and resets to automatic without losing identity', () => {
  const selected = sanitizePreferences({
    serverDevices: { main: { name: 'Miku', areaId: 'narnia', icon: 'linux' } },
  });
  expect(selected.serverDevices?.main).toEqual({ name: 'Miku', areaId: 'narnia', icon: 'linux' });
  const reset = sanitizePreferences({
    ...selected,
    serverDevices: { main: { name: 'Miku', areaId: 'narnia' } },
  });
  expect(changedPreferences(sharedPreferences(selected), sharedPreferences(reset))).toEqual({
    serverDevices: { main: { name: 'Miku', areaId: 'narnia' } },
  });
  for (const icon of ['auto', 'not-an-icon', 'https://example.com/icon.svg', {}, null]) {
    expect(sanitizePreferences({ serverDevices: { main: { icon } } }).serverDevices?.main).toEqual(
      {},
    );
  }
});

it('allows every shared preference key through the helper PATCH /api/preferences validator', () => {
  const seeded = sharedPreferences(defaults);
  expect(
    validateHelperRequest({
      method: 'PATCH',
      path: '/api/preferences',
      data: { baseRevision: '0', patch: seeded },
    }).data?.patch,
  ).toEqual(seeded);

  const custom = sharedPreferences(
    sanitizePreferences({
      iconAppearance: 'clear',
      iconVariation: 'dark',
      iconTintColor: 'purple',
    }),
  );
  expect(
    validateHelperRequest({
      method: 'PATCH',
      path: '/api/preferences',
      data: { baseRevision: '1', patch: custom },
    }).data?.patch,
  ).toEqual(custom);
});
