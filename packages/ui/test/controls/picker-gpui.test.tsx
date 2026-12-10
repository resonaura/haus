/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Combobox and Select GPUIX native glass, click/double-click toggle, and exit lifecycle', () => {
  it.skipIf(process.platform !== 'darwin')(
    'renders theme-tinted Liquid Glass matching Button optics, animates exit unmount, and handles trigger single/double-click without reopening',
    () => {
      const uiRoot = resolve(import.meta.dirname, '../..');
      const script = `
        import * as React from 'react';
        import { mkdtempSync, rmSync } from 'node:fs';
        import { tmpdir } from 'node:os';
        import { join } from 'node:path';
        import { createCanvas, loadImage } from '@napi-rs/canvas';
        import { createTestRoot, hasNativeTestRenderer } from '@kgx/react/testing';
        import { HAUS_CONTENT_HOST } from './dist/gpui/host.js';
        import { Button, Combobox, KgxScrollArea, KgxUiProvider, Select } from '@kgx/ui';
        import { px } from '@kgx/ir';

        if (!hasNativeTestRenderer) {
          console.log(JSON.stringify({ skipped: true }));
          process.exit(0);
        }

        const h = React.createElement;
        const testRoot = createTestRoot({ width: 900, height: 640 });
        try {
          const items = Array.from({ length: 12 }, (_, idx) => ({
            value: 'opt-' + idx,
            label: 'Option ' + idx,
          }));
          const renderTree = (mode, selectOpen, comboOpen, reducedMotion = false) =>
            h(
              KgxUiProvider,
              { mode, contentHost: HAUS_CONTENT_HOST, reducedMotion },
              h(
                'div',
                { style: { width: 900, height: 640, padding: 24, display: 'flex', flexDirection: 'column', gap: 16 } },
                h(Button, { id: 'ref-glass-btn', variant: 'glass' }, 'Glass'),
                h(Select, { id: 'gpui-select', open: selectOpen, value: 'opt-0', items }),
                h(Combobox, { id: 'gpui-combo', open: comboOpen, value: 'opt-0', items }),
              ),
            );

          testRoot.render(renderTree('dark', true, true, true));
          const btnDark = testRoot.renderer.findByTestId('ref-glass-btn');
          const selectDark = testRoot.renderer.findByTestId('gpui-select-popover');
          const comboDark = testRoot.renderer.findByTestId('gpui-combo-popover');

          testRoot.render(renderTree('light', true, false, true));
          const selectLight = testRoot.renderer.findByTestId('gpui-select-popover');

          // Animated exit check (reducedMotion = false): closing keeps popup mounted initially,
          // then unmounts after spring finishes.
          testRoot.render(renderTree('dark', true, false, false));
          await new Promise((r) => setTimeout(r, 260));
          testRoot.renderer.flush();
          testRoot.render(renderTree('dark', false, false, false));
          const stillMountedDuringExit = Boolean(testRoot.renderer.findByTestId('gpui-select-popover'));
          await new Promise((r) => setTimeout(r, 420));
          testRoot.renderer.flush();
          const unmountedAfterExit = !testRoot.renderer.findByTestId('gpui-select-popover');

          // Uncontrolled Select single click + double click in GPUIX:
          // - click trigger -> opens
          // - single click trigger while open -> closes (no mouseDownOutside + onActivate reopen!)
          // - reopen, then rapid double click while open -> closes and stays closed!
          const interactiveTree = () => h(
              KgxUiProvider,
              { mode: 'dark', contentHost: HAUS_CONTENT_HOST, reducedMotion: false },
              h(
                'div',
                { style: { width: 900, height: 640, padding: 24, display: 'flex' } },
                h(Select, { id: 'interactive-select', value: 'opt-0', items }),
              ),
            );
          testRoot.render(interactiveTree());
          const trg = testRoot.renderer.findByTestId('interactive-select');
          const tb = testRoot.renderer.getElementBounds(trg.id);
          const cx = tb.x + tb.width * 0.5;
          const cy = tb.y + tb.height * 0.5;

          const clickTrigger = async (waitMs) => {
            testRoot.renderer.nativeSimulateMouseDown(cx, cy, 0);
            testRoot.renderer.nativeSimulateMouseUp(cx, cy, 0);
            if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
            testRoot.renderer.flush();
          };

          await clickTrigger(220);
          const openedOnClick = Boolean(testRoot.renderer.findByTestId('interactive-select-popover'));
          // Native glyph caches must not retain the inherited alpha from the first fade frame.
          // Re-rendering the parent must leave the settled menu text fully visible as well.
          for (let i = 0; i < 5; i++) {
            testRoot.render(interactiveTree());
            testRoot.renderer.flush();
            await new Promise((r) => setTimeout(r, 30));
          }
          const textRow = testRoot.renderer.findByTestId('interactive-select-opt-opt-1');
          const textBounds = testRoot.renderer.getElementBounds(textRow.id);
          const shots = mkdtempSync(join(tmpdir(), 'haus-picker-alpha-'));
          let opaqueTextPixels = 0;
          try {
            const shot = join(shots, 'open.png');
            testRoot.renderer.captureScreenshot(shot);
            const image = await loadImage(shot);
            const canvas = createCanvas(image.width, image.height);
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            const ratio = image.width / 900;
            const pixels = context.getImageData(
              Math.ceil((textBounds.x + 20) * ratio), Math.ceil((textBounds.y + 4) * ratio),
              Math.floor((textBounds.width - 40) * ratio), Math.floor((textBounds.height - 8) * ratio),
            ).data;
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i] > 225 && pixels[i + 1] > 225 && pixels[i + 2] > 225) opaqueTextPixels++;
            }
          } finally { rmSync(shots, { recursive: true }); }

          await clickTrigger(420);
          const closedOnSingleTriggerClick = !testRoot.renderer.findByTestId('interactive-select-popover');

          await clickTrigger(220);
          const reopenedCleanly = Boolean(testRoot.renderer.findByTestId('interactive-select-popover'));

          await clickTrigger(40);
          await clickTrigger(420);
          const stayedClosedAfterDblClick = !testRoot.renderer.findByTestId('interactive-select-popover');

          // Viewport-space placement in GPUIX: when Select sits in the lower half (spaceAbove > spaceBelow),
          // popup opens ABOVE the trigger even when it fits below.
          testRoot.render(
            h(
              KgxUiProvider,
              { mode: 'dark', contentHost: HAUS_CONTENT_HOST, viewport: { width: 900, height: 640 }, reducedMotion: true },
              h(
                'div',
                {
                  style: {
                    width: 900,
                    height: 640,
                    padding: 24,
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'flex-end',
                  },
                },
                h(Select, { id: 'lower-select', open: true, value: 'opt-0', items: items.slice(0, 3) }),
              ),
            ),
          );
          const lowerTrigger = testRoot.renderer.findByTestId('lower-select');
          const lowerPop = testRoot.renderer.findByTestId('lower-select-popover');
          const lowerTriggerBounds = testRoot.renderer.getElementBounds(lowerTrigger.id);
          const lowerPopBounds = testRoot.renderer.getElementBounds(lowerPop.id);
          const openedAboveTriggerInLowerHalf =
            lowerPopBounds.y + lowerPopBounds.height <= lowerTriggerBounds.y;

          // Scrolling an ancestor ScrollView re-evaluates placement dynamically in GPUIX:
          // starts in lower half (opens above), then scrolls into upper half and flips below.
          const outerScrollRef = { current: null };
          testRoot.render(
            h(
              KgxUiProvider,
              { mode: 'dark', contentHost: HAUS_CONTENT_HOST, viewport: { width: 900, height: 640 }, reducedMotion: true },
              h(
                KgxScrollArea,
                {
                  id: 'outer-scroll',
                  scrollRef: outerScrollRef,
                  style: { layout: { width: px(900), height: px(640) } },
                },
                h(
                  'div',
                  { style: { width: 900, height: 1400, flexShrink: 0, paddingTop: 480, paddingLeft: 24, display: 'flex', flexDirection: 'column' } },
                  h(Select, { id: 'scroll-select', open: true, value: 'opt-0', items: items.slice(0, 3) }),
                ),
              ),
            ),
          );
          const beforeScrollTrigger = testRoot.renderer.getElementBounds(testRoot.renderer.findByTestId('scroll-select').id);
          const beforeScrollPop = testRoot.renderer.getElementBounds(testRoot.renderer.findByTestId('scroll-select-popover').id);
          const startedAboveBeforeScroll = beforeScrollPop.y + beforeScrollPop.height <= beforeScrollTrigger.y;

          outerScrollRef.current?.scrollTo?.({ top: 440, behavior: 'instant' });
          testRoot.renderer.flush();
          testRoot.renderer.dispatchNativeEvents();
          await new Promise((r) => setTimeout(r, 60));
          testRoot.renderer.flush();
          const afterScrollTrigger = testRoot.renderer.getElementBounds(testRoot.renderer.findByTestId('scroll-select').id);
          const afterScrollPop = testRoot.renderer.getElementBounds(testRoot.renderer.findByTestId('scroll-select-popover').id);
          const flippedBelowAfterScroll = afterScrollPop.y >= afterScrollTrigger.y + afterScrollTrigger.height;

          console.log(JSON.stringify({
            btnGlass: btnDark?.style?.liquidGlass,
            btnShadow: btnDark?.style?.boxShadow ?? null,
            selectDarkGlass: selectDark?.style?.liquidGlass,
            selectDarkBg: selectDark?.style?.backgroundColor ?? null,
            selectDarkShadow: selectDark?.style?.boxShadow ?? null,
            comboDarkGlass: comboDark?.style?.liquidGlass,
            comboDarkBg: comboDark?.style?.backgroundColor ?? null,
            comboDarkShadow: comboDark?.style?.boxShadow ?? null,
            selectLightGlass: selectLight?.style?.liquidGlass,
            stillMountedDuringExit,
            unmountedAfterExit,
            openedOnClick,
            opaqueTextPixels,
            closedOnSingleTriggerClick,
            reopenedCleanly,
            stayedClosedAfterDblClick,
            openedAboveTriggerInLowerHalf,
            startedAboveBeforeScroll,
            flippedBelowAfterScroll,
          }));
        } finally {
          testRoot.unmount();
        }
        process.exit(0);
      `;

      const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: uiRoot,
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(res.status, res.stderr || res.error?.message).toBe(0);
      const parsed = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
      if (parsed.skipped) return;
      const {
        cornerRadius: btnCornerRadius,
        tintColor: _btnTint,
        tintOpacity: _btnTintOpacity,
        ...btnOptics
      } = parsed.btnGlass as Record<string, unknown>;
      expect(btnCornerRadius).toBe(999);
      expect(parsed.selectDarkGlass).toMatchObject({
        ...btnOptics,
        cornerRadius: 15.77,
        tintColor: 'rgb(26, 26, 26)',
        tintOpacity: 0.84,
      });
      expect(parsed.comboDarkGlass).toMatchObject({
        ...btnOptics,
        cornerRadius: 15.77,
        tintColor: 'rgb(26, 26, 26)',
        tintOpacity: 0.84,
      });
      expect(parsed.selectLightGlass).toMatchObject({
        tintColor: 'rgb(255, 255, 255)',
        tintOpacity: 0.84,
        isDark: false,
      });
      expect(parsed.selectDarkBg).toBeNull();
      expect(parsed.comboDarkBg).toBeNull();
      expect(parsed.selectDarkShadow).toBeNull();
      expect(parsed.comboDarkShadow).toBeNull();
      expect(parsed.btnShadow).toBeNull();
      expect(parsed.stillMountedDuringExit).toBe(true);
      expect(parsed.unmountedAfterExit).toBe(true);
      expect(parsed.openedOnClick).toBe(true);
      expect(parsed.opaqueTextPixels).toBeGreaterThan(30);
      expect(parsed.closedOnSingleTriggerClick).toBe(true);
      expect(parsed.reopenedCleanly).toBe(true);
      expect(parsed.stayedClosedAfterDblClick).toBe(true);
      expect(parsed.openedAboveTriggerInLowerHalf).toBe(true);
      expect(parsed.startedAboveBeforeScroll).toBe(true);
      expect(parsed.flippedBelowAfterScroll).toBe(true);
    },
    20_000,
  );
});
