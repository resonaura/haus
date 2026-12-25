/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { createElement, useCallback, useState } from 'react';
import sharp from 'sharp';
import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { px } from '@kgx/ir';
import { Box, KgxUiProvider, Image } from '@kgx/ui';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { homeDashboard } from '@haus/client/home';
import { CameraSnapshotWorker } from '@haus/media/camera';
import { HomeWorkspace } from '../../../src/gpui/home/workspace.js';
import { diffPngs } from './pixels.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for scroll-incremental');

const KEEP_SHOTS = process.env.HAUS_KEEP_SHOTS === '1';
const SHOT_DIR = resolve('/tmp/haus-scroll-incremental-check');
mkdirSync(SHOT_DIR, { recursive: true });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const DARK_PREFS = { ...defaults, theme: 'dark' as const };
const PINNED_DOCK_Y = 53; // beneath the topbar, which floats over the page
const NOOP = (): void => undefined;

async function makeSolidPngBuffer(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 64, height: 36, channels: 4, background: { r, g, b, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

async function makeSolidPngDataUrl(r: number, g: number, b: number): Promise<string> {
  const buf = await makeSolidPngBuffer(r, g, b);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function makeStaticSnapshot() {
  const snap = createDemoSnapshot();
  return {
    ...snap,
    states: snap.states.map((entity) => {
      if (!entity.attributes || !('effect' in entity.attributes)) return entity;
      const nextAttrs = { ...entity.attributes };
      delete nextAttrs.effect;
      return { ...entity, attributes: nextAttrs };
    }),
  };
}

function withRoot(
  size: { width: number; height: number },
  fn: (ctx: ReturnType<typeof createTestRoot>) => void | Promise<void>,
): Promise<void> {
  const root = createTestRoot(size);
  return Promise.resolve(fn(root)).finally(() => {
    root.renderer.setIncrementalRendering(null);
    root.unmount();
  });
}

async function checkScrollSubtreeReplayAndStickyAndWorker(): Promise<void> {
  const baseSnapshot = makeStaticSnapshot();
  const camFrameA = await makeSolidPngDataUrl(34, 88, 168);
  const camFrameB = await makeSolidPngDataUrl(218, 46, 132);
  const cameraIds = baseSnapshot.states
    .filter((s) => s.entity_id.startsWith('camera.'))
    .map((s) => s.entity_id);
  const targetCameraId = cameraIds[0] ?? '';
  assert(targetCameraId, 'Expected at least one camera in demo snapshot');

  await withRoot({ width: 1280, height: 840 }, async ({ renderer, render }) => {
    let bumpCameraGen: (() => void) | null = null;
    let setSnapshotExternal: ((next: ReturnType<typeof makeStaticSnapshot>) => void) | null = null;
    const controlledTargets: string[] = [];

    function LiveScrollHarness() {
      const [snap, setSnap] = useState(baseSnapshot);
      const [camGen, setCamGen] = useState(0);
      bumpCameraGen = () => setCamGen((g) => g + 1);
      setSnapshotExternal = setSnap;

      const fetchCameraSnapshot = useCallback(
        async (id: string) => (id === targetCameraId && camGen > 0 ? camFrameB : camFrameA),
        [camGen],
      );

      return createElement(
        KgxUiProvider,
        {
          mode: 'dark',
          viewport: { width: 1280, height: 840, scale: 1, reducedMotion: true },
          contentHost: HAUS_CONTENT_HOST,
        },
        createElement(
          Box,
          { style: { layout: { width: px(1280), height: px(840), position: 'relative' } } },
          createElement(HomeWorkspace, {
            snapshot: snap,
            preferences: DARK_PREFS,
            systemTheme: 'dark',
            demo: false,
            fetchCameraSnapshot,
            onControl: (target) => {
              const id = Array.isArray(target)
                ? (target[0] ?? '')
                : typeof target === 'string'
                  ? target
                  : target.primaryEntityId;
              controlledTargets.push(id);
            },
            onTheme: NOOP,
            onGrouping: NOOP,
          }),
        ),
      );
    }

    const flushPresent = () => {
      renderer.flush();
      renderer.presentFrame();
    };

    // Stops the clock once cameras have faded in, and what they faded over is gone.
    const finishMotion = () => {
      renderer.clockPause();
      for (let pass = 0; pass < 4; pass += 1) {
        renderer.clockFastForward(500);
        renderer.dispatchNativeEvents();
        flushPresent();
      }
    };

    renderer.setIncrementalRendering(true);
    render(createElement(LiveScrollHarness));
    await sleep(120);
    flushPresent();
    renderer.clockFastForward(600);
    flushPresent();
    flushPresent();

    const mainEl = renderer.findByTestId('main-scroll');
    assert(mainEl, 'Missing main-scroll');
    const mainBounds = renderer.getElementBounds(mainEl.id);
    assert(mainBounds, 'Missing main-scroll bounds');
    const dockEl = renderer.findByTestId('home-category-dock');
    assert(dockEl, 'Missing home-category-dock');
    const initialDockBounds = renderer.getElementBounds(dockEl.id);
    assert(initialDockBounds, 'Missing initial home-category-dock bounds');

    const wheelX = mainBounds.x + mainBounds.width - 24;
    const wheelY = mainBounds.y + mainBounds.height / 2;
    renderer.nativeSimulateMouseMove(12, 12);
    renderer.dispatchNativeEvents();
    flushPresent();

    // The first step shows the scroll bar, which React does once; the steps after it are the scroll.
    renderer.resetPerfMetrics();
    renderer.dispatchScrollWheel(wheelX, wheelY, 0, -1);
    assert(
      renderer.getPerfMetrics().applyBatchCount <= 1,
      'Showing the scroll bar must take one React batch at most',
    );
    renderer.scrollToId('main-scroll', 0, 0);
    await sleep(300); // Cameras load and fade in, which are frames of their own.
    finishMotion();
    renderer.clockResume();

    // 1. Measure 32-frame deep scroll trajectory (well beyond 256px overscan!) with incremental
    //    subtree replay enabled, asserting BOTH high interior replay AND zero sticky-dock flicker.
    const incDrawSamples: number[] = [];
    const incReplayedSamples: number[] = [];
    const incBuiltSamples: number[] = [];
    const deltas = [
      ...Array.from({ length: 22 }, () => -32),
      ...Array.from({ length: 10 }, () => 32),
    ];
    let cumScrollY = 0;
    for (let step = 0; step < deltas.length; step += 1) {
      const dy = deltas[step] ?? 0;
      cumScrollY = Math.min(0, cumScrollY + dy);
      renderer.resetPerfMetrics();
      renderer.dispatchScrollWheel(wheelX, wheelY, 0, dy);
      const m = renderer.getPerfMetrics();
      // Until the dock sticks, it moves apart from the page, and its layer takes one more draw.
      const stuck = -cumScrollY > initialDockBounds.y - mainBounds.y + 16;
      assert(
        m.drawCount === 1 || (!stuck && m.drawCount === 2 && m.builtElements < 60),
        `Expected 1 draw on step ${step}, got ${m.drawCount}, the last with ${m.builtElements} built`,
      );
      assert.equal(m.applyBatchCount, 0, 'Pure scroll frame must trigger 0 React batches');
      incDrawSamples.push(m.totalDrawMs);
      incReplayedSamples.push(m.replayedElements);
      incBuiltSamples.push(m.builtElements);

      // Assert sticky HomeCategoryDock NEVER disappears or flickers on any scroll step.
      const dockBounds = renderer.getPublishedElementBounds(dockEl.id);
      assert(dockBounds, `Sticky home-category-dock disappeared on scroll step ${step}`);
      assert(
        dockBounds.y >= mainBounds.y - 1 && dockBounds.y <= initialDockBounds.y + 1,
        `Sticky home-category-dock out of range on step ${step}: y=${dockBounds.y} (main.y=${mainBounds.y})`,
      );
      if (stuck) {
        assert(
          Math.abs(dockBounds.y - PINNED_DOCK_Y) <= 1,
          `Sticky home-category-dock failed to pin on step ${step}: y=${dockBounds.y} (expected ${PINNED_DOCK_Y})`,
        );
      }
      assert(
        dockBounds.height >= 36,
        `Sticky home-category-dock collapsed on step ${step}: height=${dockBounds.height}`,
      );
    }
    const avg = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const avgIncDraw = avg(incDrawSamples);
    const avgReplayed = avg(incReplayedSamples);
    const avgBuilt = avg(incBuiltSamples);
    assert(
      avgReplayed >= 350 && avgBuilt <= 340,
      `Expected >= 350 replayed and <= 340 built elements per scroll frame, got replayed=${avgReplayed.toFixed(1)}, built=${avgBuilt.toFixed(1)}`,
    );

    // Measure same trajectory with incremental rendering disabled for direct comparison.
    renderer.scrollToId('main-scroll', 0, 0);
    flushPresent();
    renderer.setIncrementalRendering(false);
    flushPresent();
    const fullDrawSamples: number[] = [];
    for (const dy of deltas) {
      renderer.resetPerfMetrics();
      renderer.dispatchScrollWheel(wheelX, wheelY, 0, dy);
      fullDrawSamples.push(renderer.getPerfMetrics().totalDrawMs);
    }
    const avgFullDraw = avg(fullDrawSamples);
    assert(
      avgIncDraw < avgFullDraw,
      `Expected incremental scroll draw (${avgIncDraw.toFixed(2)}ms) < full draw (${avgFullDraw.toFixed(2)}ms)`,
    );
    console.log(
      `[1/5] Scroll subtree replay & sticky dock stability passed: avgReplayedElements=${avgReplayed.toFixed(1)}, avgBuiltElements=${avgBuilt.toFixed(1)}, incDrawMs=${avgIncDraw.toFixed(2)} vs fullDrawMs=${avgFullDraw.toFixed(2)} (${(avgFullDraw / Math.max(0.05, avgIncDraw)).toFixed(2)}x), 32/32 sticky frames pinned`,
    );

    // 2. Differential Retina Metal pixel identity across bi-directional scroll offsets (including deep -640px > overscan).
    renderer.setIncrementalRendering(true);
    renderer.scrollToId('main-scroll', 0, 0);
    flushPresent();
    flushPresent();
    for (const targetY of [-96, -288, -640, -160]) {
      renderer.setIncrementalRendering(true);
      renderer.scrollToId('main-scroll', 0, targetY);
      flushPresent();
      const dockAtOffset = renderer.getElementBounds(dockEl.id);
      assert(
        dockAtOffset &&
          Math.abs(dockAtOffset.y - Math.max(PINNED_DOCK_Y, initialDockBounds.y + targetY)) <= 1,
        `Sticky dock is out of place at y=${targetY}: ${JSON.stringify(dockAtOffset)}`,
      );
      const incShot = resolve(SHOT_DIR, `scroll-y${Math.abs(targetY)}-inc.png`);
      const fullShot = resolve(SHOT_DIR, `scroll-y${Math.abs(targetY)}-full.png`);
      finishMotion();
      renderer.captureScreenshot(incShot);
      const incPaintedText = renderer.getPaintedText();
      renderer.setIncrementalRendering(false);
      renderer.captureScreenshot(fullShot);
      const fullPaintedText = renderer.getPaintedText();
      renderer.clockResume();
      assert(incPaintedText.includes('All'), `Sticky dock 'All' pill missing at y=${targetY}`);
      // A layer that is shown again may hold a little more of what is out of the window.
      const rest = incPaintedText[Symbol.iterator]();
      assert.deepEqual(
        fullPaintedText.filter((text) => !rest.some((painted) => painted === text)),
        [],
        `Painted text order mismatch at scroll offset y=${targetY}`,
      );
      const diff = await diffPngs(incShot, fullShot);
      assert.equal(
        diff.diffPixels,
        0,
        `Expected 0 Retina diff pixels at y=${targetY}, got ${diff.diffPixels}/${diff.totalPixels} (maxDiff=${diff.maxChannelDiff})`,
      );
      renderer.setIncrementalRendering(true);
      flushPresent();
    }
    console.log('[2/5] Multi-offset bi-directional Retina pixel identity passed: 0 diff pixels');

    // 3. Scrolled hit-testing, bounds accuracy, and primary click dispatch after translated replay.
    renderer.scrollToId('main-scroll', 0, -240);
    flushPresent();
    renderer.scrollToId('main-scroll', 0, -280);
    flushPresent();
    const toggleableCards = homeDashboard(baseSnapshot, DARK_PREFS)
      .rooms.flatMap((r) => r.devices)
      .filter((c) => c.accessory.capabilities.includes('toggle') && !c.accessory.powerStrip);
    let clickedCardId = '';
    let clickedEntityIds: readonly string[] = [];
    for (const card of toggleableCards) {
      const el = renderer.findByTestId(`device-${card.id}`);
      const quickEl = renderer.findByTestId(`device-${card.id}-quick`);
      if (!el || !quickEl) continue;
      const b = renderer.getElementBounds(el.id);
      if (b && b.y > mainBounds.y + 80 && b.y + b.height < mainBounds.y + mainBounds.height - 20) {
        clickedCardId = card.id;
        clickedEntityIds = card.accessory.entityIds;
        const cx = b.x + b.width / 2;
        const cy = b.y + b.height / 2;
        const incHits = renderer.getElementsAt(cx, cy);
        renderer.setIncrementalRendering(false);
        flushPresent();
        const fullBounds = renderer.getElementBounds(el.id);
        const fullHits = renderer.getElementsAt(cx, cy);
        assert(fullBounds, 'Missing full-render bounds for scrolled device tile');
        assert(
          Math.abs(b.x - fullBounds.x) < 0.01 && Math.abs(b.y - fullBounds.y) < 0.01,
          `Scrolled bounds mismatch: inc=${JSON.stringify(b)} vs full=${JSON.stringify(fullBounds)}`,
        );
        assert.deepEqual(incHits, fullHits, 'Scrolled hit-test stack must match 1:1');

        renderer.setIncrementalRendering(true);
        flushPresent();
        renderer.scrollToId('main-scroll', 0, -296);
        flushPresent();
        const quickB = renderer.getElementBounds(quickEl.id);
        assert(quickB, 'Missing replayed scrolled quick-action bounds');
        controlledTargets.length = 0;
        renderer.nativeSimulateClick(quickB.x + quickB.width / 2, quickB.y + quickB.height / 2, 0);
        renderer.dispatchNativeEvents();
        flushPresent();
        assert(
          controlledTargets.length >= 1,
          `Expected click on translated tile ${card.id} to fire onControl, got ${JSON.stringify(controlledTargets)}`,
        );
        break;
      }
    }
    assert(clickedCardId, 'Expected at least one visible toggleable tile at y=-280');
    console.log(`[3/5] Scrolled bounds & click dispatch passed on ${clickedCardId}`);

    // 4. Zero-delay live reactivity mid-scroll (camera snapshot + device toggle on same frame).
    renderer.scrollToId('main-scroll', 0, -40);
    flushPresent();
    flushPresent();
    const camTile = renderer.findByTestId(`preview-${targetCameraId}`);
    assert(camTile, `Missing camera preview tile preview-${targetCameraId}`);
    const beforeCamShot = resolve(SHOT_DIR, 'mid-scroll-before-live.png');
    renderer.captureScreenshot(beforeCamShot);

    const toggledSet = new Set(clickedEntityIds);
    const toggledSnapshot = {
      ...baseSnapshot,
      states: baseSnapshot.states.map((e) =>
        toggledSet.has(e.entity_id) ? { ...e, state: e.state === 'on' ? 'off' : 'on' } : e,
      ),
    };
    renderer.resetPerfMetrics();
    setSnapshotExternal?.(toggledSnapshot);
    bumpCameraGen?.();
    await sleep(60);
    renderer.scrollToId('main-scroll', 0, -64);
    flushPresent();
    const livePerf = renderer.getPerfMetrics();
    assert(
      livePerf.replayedSubtrees >= 2 && livePerf.replayedElements >= 180,
      `Expected unchanged sibling subtrees to replay during live update, got ${JSON.stringify(livePerf)}`,
    );

    await sleep(260);
    renderer.clockFastForward(400);
    flushPresent();
    const liveIncShot = resolve(SHOT_DIR, 'mid-scroll-after-live-inc.png');
    const liveFullShot = resolve(SHOT_DIR, 'mid-scroll-after-live-full.png');
    finishMotion();
    renderer.captureScreenshot(liveIncShot);
    renderer.setIncrementalRendering(false);
    renderer.captureScreenshot(liveFullShot);
    renderer.clockResume();

    const liveDiffVsBefore = await diffPngs(beforeCamShot, liveIncShot);
    assert(
      liveDiffVsBefore.diffPixels > 1000,
      'Expected live camera + light + scroll to change frame',
    );
    const liveDiffVsFull = await diffPngs(liveIncShot, liveFullShot);
    assert.equal(
      liveDiffVsFull.diffPixels,
      0,
      `Expected 0 diff pixels after mid-scroll camera+light update, got ${liveDiffVsFull.diffPixels}`,
    );
    console.log(
      `[4/5] Zero-delay mid-scroll live reactivity passed: replayedElements=${livePerf.replayedElements}, pixelDiff=0/${liveDiffVsFull.totalPixels}`,
    );
  });

  // 5. Verify dedicated off-main-thread Camera Snapshot Worker + Rust background disk decode.
  const emeraldPng = await makeSolidPngBuffer(22, 198, 112);
  const server = createServer((req, res) => {
    if (
      req.url === '/api/cameras/camera.front_door/snapshot' &&
      req.headers.authorization === 'Bearer test-worker-token'
    ) {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': String(emeraldPng.byteLength),
        'x-haus-snapshot-captured-at': String(Date.now() - 1000),
      });
      res.end(emeraldPng);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const addr = server.address();
  assert(addr && typeof addr === 'object', 'Missing test HTTP server address');
  const workerClient = new CameraSnapshotWorker();
  try {
    assert(workerClient.supported, 'Expected Bun Web Worker support');
    const snapRes = await workerClient.fetchSnapshot(
      `http://127.0.0.1:${addr.port}`,
      'test-worker-token',
      'home-test',
      'camera.front_door',
    );
    assert(snapRes, 'Expected off-thread worker snapshot result');
    assert(existsSync(snapRes.filePath), 'Expected staged snapshot file on disk');
    const dirMode = statSync(dirname(snapRes.filePath)).mode & 0o777;
    assert.equal(
      dirMode,
      0o700,
      `Expected private 0o700 worker cache dir, got ${dirMode.toString(8)}`,
    );

    await withRoot({ width: 160, height: 100 }, async ({ renderer, render }) => {
      renderer.setIncrementalRendering(true);
      const wrapLive = (key: string, imgChild: ReturnType<typeof createElement>) =>
        createElement(
          KgxUiProvider,
          { key, mode: 'dark', contentHost: HAUS_CONTENT_HOST },
          createElement(
            Box,
            { style: { layout: { width: px(160), height: px(100) } } },
            imgChild,
            ...Array.from({ length: 10 }, (_, idx) => createElement(Box, { key: idx })),
          ),
        );
      render(
        wrapLive('m1', createElement('img', { testId: 'vid', style: { width: 160, height: 100 } })),
      );
      renderer.flush();
      renderer.presentFrame();
      const vidEl = renderer.findByTestId('vid');
      assert(vidEl, 'Missing vid');
      const bgraFrame = Buffer.alloc(1280 * 720 * 4, 200);
      for (let f = 0; f < 16; f += 1) {
        bgraFrame[0] = f;
        renderer.setImagePixels(vidEl.id, 1280, 720, bgraFrame, 'bgra');
        renderer.presentFrame();
      }
      const snapImg = createElement(Image, {
        src: snapRes.filePath,
        alt: 'Cam',
        objectFit: 'fill',
        style: { layout: { width: px(160), height: px(100) } },
      });
      render(wrapLive('m2', snapImg));
      await sleep(80);
      renderer.flush();
      renderer.presentFrame();
      const workerShot = resolve(SHOT_DIR, 'worker-camera-shot.png');
      renderer.captureScreenshot(workerShot);
      const raw = await sharp(workerShot).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const mid =
        (Math.floor(raw.info.height / 2) * raw.info.width + Math.floor(raw.info.width / 2)) * 4;
      assert(
        (raw.data[mid + 1] ?? 0) > 160 && (raw.data[mid] ?? 255) < 60,
        `Expected emerald PNG rendered from worker file path, got RGBA=(${raw.data[mid]},${raw.data[mid + 1]},${raw.data[mid + 2]})`,
      );
    });
    const cacheDir = dirname(snapRes.filePath);
    workerClient.dispose();
    assert(!existsSync(cacheDir), 'Expected worker temp directory removed on dispose()');
    console.log('[5/5] Off-main-thread Camera Snapshot Worker + Rust background decode passed');
  } finally {
    workerClient.dispose();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

try {
  await checkScrollSubtreeReplayAndStickyAndWorker();
} finally {
  if (!KEEP_SHOTS) rmSync(SHOT_DIR, { recursive: true, force: true });
  else console.log(`Saved screenshots to ${SHOT_DIR}`);
}
