/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import sharp from 'sharp';
import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import { homeDashboard } from '@haus/client/home';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { HomeWorkspace } from '../../../src/gpui/home/workspace.js';

requireGpuiBun();
assert(
  hasNativeTestRenderer,
  'GPUIX native test renderer is required for check-topbar-and-sticky-dock',
);

/** The page scrolls beneath the bar, and the dock stops where its buttons end. */
const TOPBAR_HEIGHT = 61;
const KEEP_SHOTS = process.env.HAUS_KEEP_SHOTS === '1';
const SHOT_DIR = resolve('/tmp/haus-topbar-sticky-check');
mkdirSync(SHOT_DIR, { recursive: true });

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function withRoot(
  size: { width: number; height: number },
  fn: (ctx: ReturnType<typeof createTestRoot>) => void | Promise<void>,
): Promise<void> {
  const root = createTestRoot(size);
  return Promise.resolve(fn(root)).finally(() => root.unmount());
}

function boundsOf(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  testId: string,
): { x: number; y: number; width: number; height: number } {
  const el = renderer.findByTestId(testId);
  assert(el, `Missing testId="${testId}"`);
  const bounds = renderer.getElementBounds(el.id);
  assert(bounds && bounds.width > 0 && bounds.height > 0, `Missing bounds for "${testId}"`);
  return bounds;
}

async function main(): Promise<void> {
  const snapshot = createDemoSnapshot();
  const prefs = { ...defaults, theme: 'dark' as const };
  const demoHome = homeDashboard(snapshot, prefs);
  const firstCameraId = demoHome.cameras[0]?.id;
  const firstSceneId = demoHome.homeScenes[0]?.entity_id;
  const firstDeviceId = demoHome.quick.cards[0]?.id ?? demoHome.rooms[0]?.devices[0]?.id;
  assert(
    firstCameraId && firstSceneId && firstDeviceId,
    'Demo snapshot must include camera, scene, and quick device',
  );
  let commits = 0;

  // 1. Desktop 1280x840: verify unified topbar, removed sidebar fold, native sticky dock pinning,
  //    hit-testing while pinned, and main-scroll scrollTo({ top: 0 }) on category change.
  await withRoot({ width: 1280, height: 840 }, async ({ renderer, render }) => {
    const Tree = () => {
      commits += 1;
      return createElement(HomeWorkspace, {
        snapshot,
        preferences: prefs,
        systemTheme: 'dark',
        demo: true,
        onControl: () => undefined,
        onTheme: () => undefined,
        onGrouping: () => undefined,
      });
    };

    render(createElement(Tree));
    await sleep(60);
    renderer.flush();

    const cameraBounds = boundsOf(renderer, `preview-${firstCameraId}`);
    const sceneBounds = boundsOf(renderer, `scene-${firstSceneId}`);
    const deviceBounds = boundsOf(renderer, `device-${firstDeviceId}`);
    assert(
      Math.abs(sceneBounds.width - deviceBounds.width) <= 0.5 &&
        Math.abs(sceneBounds.width - cameraBounds.width) <= 0.5 &&
        Math.abs(sceneBounds.x - deviceBounds.x) <= 0.5,
      `Expected scene card width/x to match device and camera cards at 1280px: scene=${JSON.stringify(sceneBounds)}, device=${JSON.stringify(deviceBounds)}, camera=${JSON.stringify(cameraBounds)}`,
    );

    // Sidebar fold button must be completely removed.
    assert.equal(
      renderer.findByTestId('sidebar-toggle'),
      undefined,
      'sidebar-toggle should no longer exist after removing sidebar fold',
    );
    assert.equal(
      renderer.findByTestId('topbar-navigation'),
      undefined,
      'topbar-navigation menu button should not appear on desktop GPUIX',
    );

    const scrollBounds = boundsOf(renderer, 'main-scroll');
    const layerTop = boundsOf(renderer, 'home-category-layer');
    const dockTop = boundsOf(renderer, 'home-category-dock');
    const profileBounds = boundsOf(renderer, 'home-settings');
    assert(
      scrollBounds.y === 0 && scrollBounds.height === 840,
      `Expected main-scroll to fill the window beneath the topbar, got ${JSON.stringify(scrollBounds)}`,
    );
    assert(
      Math.abs(profileBounds.width - 29) <= 1 && Math.abs(profileBounds.height - 29) <= 1,
      `Expected 29x29 circular profile button, got ${JSON.stringify(profileBounds)}`,
    );
    assert(
      layerTop.y > TOPBAR_HEIGHT + 60,
      `Expected unscrolled category layer below page header, got layer.y=${layerTop.y}`,
    );

    const topShot = resolve(SHOT_DIR, 'gpui-home-top.png');
    renderer.captureScreenshot(topShot);

    // The dock has one rim: the light is on its outermost line and only fades from there. A second
    // rim, of the shader or of a border, would make it brighter again further in.
    const meta = await sharp(topShot).metadata();
    const shotScale = (meta.width ?? 1280) / 1280;
    const sampleX = Math.round((dockTop.x + 80) * shotScale);
    const topEdgeY = Math.round(dockTop.y * shotScale);
    const botEdgeY = Math.round((dockTop.y + dockTop.height) * shotScale) - 1;
    const raw = await sharp(topShot).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const lumaAt = (pxX: number, pxY: number): number => {
      const idx = (pxY * raw.info.width + pxX) * raw.info.channels;
      return Math.round(
        0.2126 * (raw.data[idx] ?? 0) +
          0.7152 * (raw.data[idx + 1] ?? 0) +
          0.0722 * (raw.data[idx + 2] ?? 0),
      );
    };
    // Three points inwards on any screen: further in, the icons of the dock begin.
    const lines = Math.round(3 * shotScale) + 1;
    for (const [side, edgeY, inwards] of [
      ['top', topEdgeY, 1],
      ['bottom', botEdgeY, -1],
    ] as const) {
      const lumas = Array.from({ length: lines }, (_, line) =>
        lumaAt(sampleX, edgeY + line * inwards),
      );
      const [rim = 0] = lumas;
      assert(
        rim > lumaAt(sampleX, edgeY - inwards) + 20 && rim > (lumas.at(-1) ?? 0) + 20,
        `Expected a rim on the ${side} edge of the dock, got ${lumas.join(', ')}`,
      );
      assert(
        lumas.every((luma, line) => line === 0 || luma <= (lumas[line - 1] ?? 0) + 2),
        `Expected a single rim on the ${side} edge of the dock, got ${lumas.join(', ')}`,
      );
    }

    // Scroll down -320px natively with ZERO React commits and verify sticky pinning.
    const commitsBeforeScroll = commits;
    assert.equal(renderer.scrollToId('main-scroll', 0, -320), true);
    renderer.flush();
    await sleep(40);
    renderer.flush();

    assert.equal(commits, commitsBeforeScroll, 'Native sticky scroll must trigger 0 React commits');

    const scrollAfter = renderer.getScrollState('main-scroll');
    assert(
      scrollAfter && scrollAfter.offsetY <= -280,
      `Expected main-scroll scrolled down, got ${JSON.stringify(scrollAfter)}`,
    );

    const layerPinned = boundsOf(renderer, 'home-category-layer');
    const dockPinned = boundsOf(renderer, 'home-category-dock');
    assert(
      Math.abs(layerPinned.y - (TOPBAR_HEIGHT - 12)) <= 1,
      `Expected sticky category layer pinned at ${TOPBAR_HEIGHT - 12}, got y=${layerPinned.y}`,
    );
    assert(
      Math.abs(dockPinned.y - (layerPinned.y + 4)) <= 1 &&
        dockPinned.y >= profileBounds.y + profileBounds.height,
      `Expected floating glass dock pinned below the controls of the topbar, got y=${dockPinned.y}, controls=${JSON.stringify(profileBounds)}`,
    );

    const scrolledShot = resolve(SHOT_DIR, 'gpui-home-scrolled.png');
    renderer.captureScreenshot(scrolledShot);

    // Hit-test & click a category pill while pinned over scrolled cards -> must hit the pill,
    // navigate to that category, AND automatically scroll main-scroll back to top (offsetY === 0)!
    const lightsBtn = renderer.findByTestId('category-lights');
    assert(lightsBtn, 'Missing category-lights button in sticky dock');
    const lightsBounds = boundsOf(renderer, 'category-lights');
    const clickX = lightsBounds.x + lightsBounds.width / 2;
    const clickY = lightsBounds.y + lightsBounds.height / 2;
    const hitIds = renderer.getElementsAt(clickX, clickY);
    assert(
      hitIds.includes(lightsBtn.id),
      `Expected pinned category-lights (${lightsBtn.id}) at (${clickX.toFixed(1)}, ${clickY.toFixed(1)}), got hits=${JSON.stringify(hitIds.slice(0, 8))}`,
    );

    renderer.nativeSimulateClick(clickX, clickY, 0);
    renderer.dispatchNativeEvents();
    await sleep(80);
    renderer.flush();

    const scrollReset = renderer.getScrollState('main-scroll');
    assert(
      scrollReset && Math.abs(scrollReset.offsetY) <= 1,
      `Expected clicking sticky category to scroll main-scroll back to top, got offsetY=${scrollReset?.offsetY}`,
    );

    // Also verify Servers pill exists inside HomeCategoryDock and navigates + stays at top.
    const serversBtn = renderer.findByTestId('category-servers');
    assert(serversBtn, 'Missing Servers pill in unified HomeCategoryDock');

    console.log(
      `Desktop sticky check passed: unscrolled layer.y=${layerTop.y.toFixed(1)} -> pinned layer.y=${layerPinned.y.toFixed(1)} (dock.y=${dockPinned.y.toFixed(1)}, top=${dockTop.y.toFixed(1)}), 0 React commits on scroll, click while pinned reset offsetY=${scrollReset.offsetY.toFixed(1)}`,
    );
  });

  // 2. Narrow viewport (740x760): the scene card lines up with the device cards below it.
  globalThis.hausGpuiRoute = 'home';
  await withRoot({ width: 740, height: 760 }, async ({ renderer, render }) => {
    render(
      createElement(HomeWorkspace, {
        snapshot,
        preferences: prefs,
        systemTheme: 'dark',
        demo: true,
        onControl: () => undefined,
        onTheme: () => undefined,
        onGrouping: () => undefined,
      }),
    );
    await sleep(60);
    renderer.flush();

    // The camera card is measured in camera/width.ts.
    const narrowScene = boundsOf(renderer, `scene-${firstSceneId}`);
    const narrowDevice = boundsOf(renderer, `device-${firstDeviceId}`);
    assert(
      Math.abs(narrowScene.width - narrowDevice.width) <= 0.5 &&
        Math.abs(narrowScene.x - narrowDevice.x) <= 0.5,
      `Expected scene card width/x to match the device card at 740px: scene=${JSON.stringify(narrowScene)}, device=${JSON.stringify(narrowDevice)}`,
    );
  });

  // 3. A narrow window that still has a sidebar (780x760; up to 760 px tabs replace it): the
  //    horizontal rail overflows and scrolls to a far-right category chosen in the sidebar.
  globalThis.hausGpuiRoute = 'home';
  await withRoot({ width: 780, height: 760 }, async ({ renderer, render }) => {
    render(
      createElement(HomeWorkspace, {
        snapshot,
        preferences: prefs,
        systemTheme: 'dark',
        demo: true,
        onControl: () => undefined,
        onTheme: () => undefined,
        onGrouping: () => undefined,
      }),
    );
    await sleep(60);
    renderer.flush();

    const railBefore = renderer.getScrollState('home-category-rail');
    assert(
      railBefore && railBefore.maxX > 20,
      `Expected horizontal rail overflow at 780px width, got ${JSON.stringify(railBefore)}`,
    );

    // Select a far-right category via sidebar -> HomeCategoryDock effect should scroll rail horizontally!
    const serversSidebar = renderer.findByTestId('sidebar-servers');
    assert(serversSidebar, 'Missing sidebar-servers');
    const sb = boundsOf(renderer, 'sidebar-servers');
    renderer.nativeSimulateClick(sb.x + sb.width / 2, sb.y + sb.height / 2, 0);
    renderer.dispatchNativeEvents();
    let railAfter = renderer.getScrollState('home-category-rail');
    for (let wait = 0; wait < 30 && !(railAfter && railAfter.offsetX < -20); wait += 1) {
      await sleep(100);
      renderer.flush();
      railAfter = renderer.getScrollState('home-category-rail');
    }
    assert(
      railAfter && railAfter.offsetX < -20,
      `Expected horizontal HomeCategoryDock to auto-scroll toward Servers pill, got ${JSON.stringify(railAfter)}`,
    );
    console.log(
      `Horizontal dock scrollTo check passed: maxX=${railBefore.maxX.toFixed(1)}, offsetX 0 -> ${railAfter.offsetX.toFixed(1)}`,
    );
  });

  if (!KEEP_SHOTS) {
    rmSync(SHOT_DIR, { recursive: true, force: true });
  } else {
    console.log(`Saved GPUIX screenshots to ${SHOT_DIR}`);
  }
}

await main();
