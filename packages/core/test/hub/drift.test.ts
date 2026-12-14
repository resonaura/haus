/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { validateHubServiceRequest } from '../../src/hub/request.js';
import { defaults } from '../../src/preferences/preferences.js';
import { sharedPreferencePatch } from '../../src/preferences/shared.js';

describe('client and Hub contract drift fixes (Phase 78)', () => {
  it('lets desktop clients set a camera spotlight through the Hub service bridge', () => {
    const request = {
      method: 'POST',
      path: '/api/cameras/camera.porch/spotlight',
      data: { entityId: 'light.porch_spotlight', on: true },
    };
    expect(validateHubServiceRequest(request)).toMatchObject({ path: request.path });
    expect(() =>
      validateHubServiceRequest({ ...request, path: '/api/cameras/camera.porch/spotlights' }),
    ).toThrow();
    for (const data of [
      { entityId: 'light.porch', brightness: 101 },
      { entityId: 'lock.front', on: true },
      { entityId: 'light.porch', on: 'yes' },
      { entityId: 'light.porch', script: 'x' },
    ]) {
      expect(() => validateHubServiceRequest({ ...request, data })).toThrow(
        'Invalid camera spotlight command.',
      );
    }
  });

  it('sends only shared preference keys, with values from the sanitized result', () => {
    const next = { ...defaults, favorites: ['light.a'] };
    expect(
      sharedPreferencePatch({ favorites: ['light.a', 'light.a'], lightMemories: {} }, next),
    ).toEqual({ favorites: ['light.a'] });
    expect(sharedPreferencePatch({ lightMemories: {} })).toBeUndefined();
  });
});
