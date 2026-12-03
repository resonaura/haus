/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { createElement } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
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

    const tabDestinations = root.renderer.findByTestId('media-tab-destinations');
    assert(tabDestinations, 'Missing media-tab-destinations in GPUIX');
    const tabGroups = root.renderer.findByTestId('media-tab-groups');
    assert(tabGroups, 'Missing media-tab-groups in GPUIX');
    const tabIntercom = root.renderer.findByTestId('media-tab-intercom');
    assert(tabIntercom, 'Missing media-tab-intercom in GPUIX');
    const tabReceivers = root.renderer.findByTestId('media-tab-receivers');
    assert(tabReceivers, 'Missing media-tab-receivers in GPUIX');

    // Switch to Speakers & TV destination picker
    const destBounds = root.renderer.getElementBounds(tabDestinations.id);
    assert(destBounds && destBounds.width > 0 && destBounds.height > 0, 'Invalid dest tab bounds');
    root.renderer.nativeSimulateClick(
      destBounds.x + destBounds.width / 2,
      destBounds.y + destBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 250));
    assert(root.renderer.findByTestId('media-picker'), 'Missing MediaDestinationPicker in GPUIX');

    // Switch to Multiroom & Surround studio and select Surround mode
    const grpBounds = root.renderer.getElementBounds(tabGroups.id);
    assert(grpBounds && grpBounds.width > 0, 'Invalid groups tab bounds');
    root.renderer.nativeSimulateClick(
      grpBounds.x + grpBounds.width / 2,
      grpBounds.y + grpBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 250));
    const surroundModeBtn = root.renderer.findByTestId('group-mode-surround');
    assert(surroundModeBtn, 'Missing group-mode-surround in GPUIX');
    const surrBounds = root.renderer.getElementBounds(surroundModeBtn.id);
    assert(surrBounds && surrBounds.width > 0, 'Invalid surround button bounds');
    root.renderer.nativeSimulateClick(
      surrBounds.x + surrBounds.width / 2,
      surrBounds.y + surrBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 250));
    assert(root.renderer.findByTestId('stage-role-FL'), 'Missing stage-role-FL on GPUIX stage');
    assert(root.renderer.findByTestId('stage-role-LFE'), 'Missing stage-role-LFE on GPUIX stage');

    // Switch to Intercom workspace
    const icBounds = root.renderer.getElementBounds(tabIntercom.id);
    assert(icBounds && icBounds.width > 0, 'Invalid intercom tab bounds');
    root.renderer.nativeSimulateClick(
      icBounds.x + icBounds.width / 2,
      icBounds.y + icBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 250));
    assert(
      root.renderer.findByTestId('haus-intercom-panel'),
      'Missing haus-intercom-panel in GPUIX',
    );

    // Switch to Hub Receivers settings
    const rxBounds = root.renderer.getElementBounds(tabReceivers.id);
    assert(rxBounds && rxBounds.width > 0, 'Invalid receivers tab bounds');
    root.renderer.nativeSimulateClick(
      rxBounds.x + rxBounds.width / 2,
      rxBounds.y + rxBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 250));
    assert(
      root.renderer.findByTestId('receiver-master-enable'),
      'Missing receiver-master-enable in GPUIX',
    );

    console.log('GPUIX native media-and-intercom check passed.');
  } finally {
    root.unmount();
  }
}

await main();
