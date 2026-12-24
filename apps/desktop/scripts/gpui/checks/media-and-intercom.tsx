/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { createElement } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { HomeWorkspace } from '../../../src/gpui/home/workspace.js';

requireGpuiBun();
assert(
  hasNativeTestRenderer,
  'GPUIX native test renderer is required for media-and-intercom check',
);

async function main(): Promise<void> {
  const snapshot = createDemoSnapshot();
  const prefs = { ...defaults, theme: 'dark' as const };
  globalThis.hausGpuiRoute = 'audio';

  const root = createTestRoot({ width: 1320, height: 880 });
  try {
    await root.render(
      createElement(HomeWorkspace, {
        snapshot,
        preferences: prefs,
        demo: true,
        canFavorite: true,
        onControl: () => {},
        onFavorite: () => {},
        onTheme: () => {},
        onGrouping: () => {},
        onPreferencesPatch: () => {},
      }),
    );
    await new Promise((r) => setTimeout(r, 700));

    // A tab is looked up for each press: the bar may put a new one in its place.
    const press = async (id: string) => {
      const element = root.renderer.findByTestId(id);
      assert(element, `Missing ${id} in GPUIX`);
      const bounds = root.renderer.getElementBounds(element.id);
      assert(bounds && bounds.width > 0 && bounds.height > 0, `Invalid ${id} bounds`);
      root.renderer.nativeSimulateClick(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
        0,
      );
      await new Promise((r) => setTimeout(r, 250));
    };
    const shown = (id: string) => assert(root.renderer.findByTestId(id), `Missing ${id} in GPUIX`);

    for (const tab of ['destinations', 'groups', 'intercom', 'receivers'])
      shown(`media-tab-${tab}`);

    await press('media-tab-destinations');
    shown('media-picker');

    await press('media-tab-groups');
    await press('group-mode-surround');
    shown('stage-role-FL');
    shown('stage-role-LFE');

    await press('media-tab-intercom');
    shown('haus-intercom-panel');

    await press('media-tab-receivers');
    shown('receiver-master-enable');

    console.log('GPUIX native media-and-intercom check passed.');
  } finally {
    root.unmount();
  }
}

await main();
