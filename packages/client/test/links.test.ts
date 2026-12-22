/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import type { HomeRoute } from '@haus/ui/components';
import { formatHomeLink, parseHomeLink } from '../src/home/links/index.js';

describe('links to a page of the home', () => {
  it('opens what it was made from, in a browser and in the app', () => {
    const routes: HomeRoute[] = ['home', 'devices', 'room:living_room', 'category:lights'];
    for (const route of routes) {
      const path = formatHomeLink(route);
      expect(parseHomeLink(`#${path}`)).toBe(route);
      expect(parseHomeLink(`haus:/${path}`)).toBe(route);
    }
  });

  it('ignores what is not a page', () => {
    for (const link of [
      '',
      '#',
      'haus://',
      'haus://nowhere',
      'haus://constructor',
      'haus://menu',
      'haus://room/a/b',
      'haus://room/%E0%A4%A',
      'haus://room/<script>',
      `haus://room/${'x'.repeat(200)}`,
      'haus://calibrate?session=1',
    ])
      expect(parseHomeLink(link), link).toBeUndefined();
  });
});
