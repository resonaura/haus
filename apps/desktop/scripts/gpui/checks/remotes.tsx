/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { createElement } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import { addButton, addRing, createRemote, updateButtonShape, updateKey } from '@haus/core/remote';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { HomeWorkspace } from '../../../src/gpui/home/workspace.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for remotes check');

const KEEP_SHOTS = process.env.HAUS_KEEP_SHOTS === '1';
const SHOT_DIR = process.env.HAUS_REMOTES_SHOT_DIR ?? '/tmp/haus-gpui-remotes-check';
mkdirSync(SHOT_DIR, { recursive: true });

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected value');
  return value;
}

async function main(): Promise<void> {
  const snapshot = createDemoSnapshot();
  let tv = createRemote('tv', 'Living Room TV');
  tv = must(addRing(tv, 'dpad', 3, { col: 0, row: 0 }));
  tv = updateKey(
    tv,
    { itemId: 'dpad', direction: 'up' },
    { label: 'Up', tone: 'danger', signals: ['nec:0x4:0x1'] },
  );
  tv = updateKey(
    tv,
    { itemId: 'dpad', direction: 'center' },
    { label: 'OK', tone: 'warning', binding: { kind: 'scene', entityId: 'scene.movie_time' } },
  );
  tv = must(addButton(tv, 'vol', { col: 0, row: 3 }));
  tv = updateButtonShape(tv, 'vol', 'squircle');
  tv = updateKey(
    tv,
    { itemId: 'vol' },
    { label: 'Vol+', icon: 'volume-2', tone: 'success', signals: ['nec:0x4:0x8', 'nec:0x4:0xFF'] },
  );
  tv = must(addButton(tv, 'pwr', { col: 1, row: 3 }));
  tv = updateButtonShape(tv, 'pwr', 'square');
  tv = updateKey(
    tv,
    { itemId: 'pwr' },
    {
      icon: 'power',
      tone: 'danger',
      signals: ['nec:0x4:0x8'],
      binding: { kind: 'scene', entityId: 'scene.good_night' },
    },
  );

  const prefs = { ...defaults, theme: 'dark' as const, remotes: { tv } };
  globalThis.hausGpuiRoute = 'remotes';

  const root = createTestRoot({ width: 1280, height: 860 });
  try {
    const controlCalls: unknown[] = [];
    await root.render(
      createElement(HomeWorkspace, {
        snapshot,
        preferences: prefs,
        demo: true,
        canFavorite: true,
        onControl: (target, intent) => controlCalls.push([target, intent]),
        onFavorite: () => {},
        onTheme: () => {},
        onGrouping: () => {},
        onPreferencesPatch: () => {},
      }),
    );
    await new Promise((r) => setTimeout(r, 900));

    const viewerListen = root.renderer.findByTestId('remote-listen-toggle');
    assert(viewerListen, 'Missing remote-listen-toggle button in GPUIX');
    const viewerEdit = root.renderer.findByTestId('remote-edit');
    assert(viewerEdit, 'Missing remote-edit button in GPUIX');
    const pwrEl = root.renderer.findByTestId('remote-pwr');
    assert(pwrEl, 'Missing remote-pwr button in GPUIX');
    const dpadEl = root.renderer.findByTestId('remote-dpad-up');
    const dpadOk = root.renderer.findByTestId('remote-dpad-center');
    assert(dpadOk, 'Missing remote-dpad-center in GPUIX');
    assert(dpadEl, 'Missing remote-dpad-up in GPUIX');
    const pwrBounds = root.renderer.getElementBounds(pwrEl.id);
    assert(pwrBounds && pwrBounds.width > 0 && pwrBounds.height > 0, 'Bad pwr bounds');
    const okBounds = root.renderer.getElementBounds(dpadOk.id);
    assert(okBounds && okBounds.width > 0 && okBounds.height > 0, 'Bad ok bounds');
    const editBounds = root.renderer.getElementBounds(viewerEdit.id);
    assert(editBounds && editBounds.width > 0 && editBounds.height > 0, 'Bad edit bounds');
    assert(root.renderer.findByText('Movie time'), 'Missing linked scene badge for Movie time');
    assert(root.renderer.findByText('Good night'), 'Missing linked scene badge for Good night');

    root.renderer.captureScreenshot(`${SHOT_DIR}/viewer.png`);

    root.renderer.nativeSimulateClick(
      okBounds.x + okBounds.width / 2,
      okBounds.y + okBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(controlCalls, [['scene.movie_time', 'run']]);

    root.renderer.nativeSimulateClick(
      editBounds.x + editBounds.width / 2,
      editBounds.y + editBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 400));
    const nameInputEl = root.renderer.findByTestId('remote-name');
    assert(nameInputEl, 'Missing remote-name input in GPUIX editor');
    const nameInputBounds = root.renderer.getElementBounds(nameInputEl.id);
    assert(
      nameInputBounds &&
        nameInputBounds.width >= 200 &&
        nameInputBounds.height >= 30 &&
        nameInputBounds.height <= 38,
      `Bad remote-name input bounds: ${JSON.stringify(nameInputBounds)}`,
    );
    const deviceSelectEl = root.renderer.findByTestId('remote-device');
    assert(deviceSelectEl, 'Missing remote-device select in GPUIX editor');
    const deviceSelectBounds = root.renderer.getElementBounds(deviceSelectEl.id);
    assert(
      deviceSelectBounds && deviceSelectBounds.width >= 200 && deviceSelectBounds.height <= 50,
      `Bad remote-device select bounds: ${JSON.stringify(deviceSelectBounds)}`,
    );
    root.renderer.captureScreenshot(`${SHOT_DIR}/editor-settings.png`);
    const pwrEditEl = root.renderer.findByTestId('remote-pwr');
    assert(pwrEditEl, 'Missing remote-pwr in editor');
    const pwrEditBounds = root.renderer.getElementBounds(pwrEditEl.id);
    assert(pwrEditBounds && pwrEditBounds.width > 0, 'Bad pwrEditBounds');
    root.renderer.nativeSimulateClick(
      pwrEditBounds.x + pwrEditBounds.width / 2,
      pwrEditBounds.y + pwrEditBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 900));

    assert(root.renderer.findByTestId('remote-learn'), 'Missing remote-learn in GPUIX editor');
    assert(
      root.renderer.findByTestId('remote-learn-add'),
      'Missing remote-learn-add in GPUIX editor',
    );
    assert(
      root.renderer.findByTestId('remote-shape-square'),
      'Missing remote-shape-square swatch in GPUIX editor',
    );
    assert(
      root.renderer.findByTestId('remote-shape-squircle'),
      'Missing remote-shape-squircle swatch in GPUIX editor',
    );
    root.renderer.captureScreenshot(`${SHOT_DIR}/editor-key.png`);

    // Select bound key (dpad center) to verify inline physical-listen warning & button.
    const dpadCenterEdit = root.renderer.findByTestId('remote-dpad-center');
    assert(dpadCenterEdit, 'Missing remote-dpad-center in editor');
    const centerEditBounds = root.renderer.getElementBounds(dpadCenterEdit.id);
    assert(centerEditBounds && centerEditBounds.width > 0, 'Bad centerEditBounds');
    root.renderer.nativeSimulateClick(
      centerEditBounds.x + centerEditBounds.width / 2,
      centerEditBounds.y + centerEditBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 150));
    assert(
      root.renderer.findByTestId('remote-enable-listen'),
      'Missing remote-enable-listen inline prompt for bound key when listen is off',
    );

    // Clicking any empty + slot opens the placement chooser with fit reasons in parentheses.
    const emptySlot = root.renderer.findByTestId('remote-slot-2-3');
    assert(emptySlot, 'Missing empty slot remote-slot-2-3 in GPUIX editor');
    const slotBounds = root.renderer.getElementBounds(emptySlot.id);
    assert(slotBounds && slotBounds.width > 0, 'Bad slotBounds');
    root.renderer.nativeSimulateClick(
      slotBounds.x + slotBounds.width / 2,
      slotBounds.y + slotBounds.height / 2,
      0,
    );
    await new Promise((r) => setTimeout(r, 150));
    assert(
      root.renderer.findByTestId('remote-add-button'),
      'Missing remote-add-button in slot chooser',
    );
    assert(
      root.renderer.findByText('Ring pad (3×3) (exceeds right & bottom edges)'),
      'Expected Ring pad (3×3) disabled reason in parentheses',
    );
    root.renderer.captureScreenshot(`${SHOT_DIR}/editor.png`);

    console.log('PASS GPUIX Remotes viewer + editor + Lucide glyphs + scene run', {
      pwrBounds,
      controlCalls,
    });
  } finally {
    root.unmount();
    globalThis.hausGpuiRoute = undefined;
    if (!KEEP_SHOTS) rmSync(SHOT_DIR, { recursive: true, force: true });
  }
}

void main();
