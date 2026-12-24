/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** In a narrow window a camera card is as wide as the scene card and the device card below it. */
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { createTestRoot } from '@kgx/react/testing';
import { homeDashboard } from '@haus/client/home';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import { requireGpuiBun } from '../../../../src/gpui/bun.js';
import { HomeWorkspace } from '../../../../src/gpui/home/workspace.js';

requireGpuiBun();
const snapshot = createDemoSnapshot();
const preferences = { ...defaults, theme: 'dark' as const };
const home = homeDashboard(snapshot, preferences);
const cards = {
  camera: `preview-${home.cameras[0]?.id}`,
  scene: `scene-${home.homeScenes[0]?.entity_id}`,
  device: `device-${home.quick.cards[0]?.id ?? home.rooms[0]?.devices[0]?.id}`,
};

globalThis.hausGpuiRoute = 'home';
const { renderer, render, unmount } = createTestRoot({ width: 740, height: 760 });
let failure: unknown;
try {
  render(
    createElement(HomeWorkspace, {
      snapshot,
      preferences,
      systemTheme: 'dark',
      demo: true,
      onControl: () => undefined,
      onTheme: () => undefined,
      onGrouping: () => undefined,
      onFavorite: () => undefined,
    }),
  );
  await delay(60);
  renderer.flush();
  const width = (testId: string): number => {
    const element = renderer.findByTestId(testId);
    assert(element, `Missing ${testId}`);
    const bounds = renderer.getElementBounds(element.id);
    assert(bounds && bounds.width > 0, `Missing bounds of ${testId}`);
    return bounds.width;
  };
  const camera = width(cards.camera);
  const scene = width(cards.scene);
  const device = width(cards.device);
  assert(
    Math.abs(camera - scene) <= 0.5 && Math.abs(camera - device) <= 0.5,
    `Expected the camera card to match the cards at 740px: camera=${camera}, scene=${scene}, device=${device}`,
  );
  console.log(`Narrow cards passed: all are ${camera.toFixed(1)} px wide.`);
} catch (error) {
  failure = error;
} finally {
  unmount();
}
if (failure) console.error(failure);
process.exit(failure ? 1 : 0);
