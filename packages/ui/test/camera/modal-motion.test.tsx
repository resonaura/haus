/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CameraChromeContrast } from '../../src/components/cameras/chrome/contrast.js';
import { CameraCloseButton, CameraModalView, CameraViewMode } from '../../src/components/index.js';
import {
  DIALOG_EXIT_DURATION_MS,
  DIALOG_ZOOM_ENTER_DURATION_MS,
  DIALOG_ZOOM_ENTER_EASE,
  DIALOG_ZOOM_EXIT_DURATION_MS,
  DIALOG_ZOOM_EXIT_EASE,
  DIALOG_ZOOM_UNMOUNT_MS,
  dialogBackdropMotion,
  dialogExitDurationMs,
  dialogPanelMotion,
} from '../../src/primitives/dialog-motion.js';
import { HausModalOverlay, HausUiProvider } from '../../src/primitives/index.js';

describe('camera modal zoom-in and zoom-out motion', () => {
  it('defines subtle centered zoom-in and zoom-out specs with soft non-sluggish easing', () => {
    const open = dialogPanelMotion(false, 'zoom');
    expect(open.initial).toEqual({ opacity: 0, scale: 0.93 });
    expect(open.animate).toEqual({ opacity: 1, scale: 1 });
    expect(open.durationMs).toBe(DIALOG_ZOOM_ENTER_DURATION_MS);
    expect(open.ease).toEqual(DIALOG_ZOOM_ENTER_EASE);
    expect(open.originX).toBe(0.5);
    expect(open.originY).toBe(0.5);

    const close = dialogPanelMotion(true, 'zoom');
    expect(close.animate).toEqual({ opacity: 0, scale: 0.93 });
    expect(close.durationMs).toBe(DIALOG_ZOOM_EXIT_DURATION_MS);
    expect(close.ease).toEqual(DIALOG_ZOOM_EXIT_EASE);
    expect(close.originX).toBe(0.5);
    expect(close.originY).toBe(0.5);

    expect(dialogExitDurationMs('zoom')).toBe(DIALOG_ZOOM_UNMOUNT_MS);
    expect(dialogExitDurationMs('zoom')).toBeGreaterThanOrEqual(DIALOG_ZOOM_EXIT_DURATION_MS);
    expect(dialogExitDurationMs('default')).toBe(DIALOG_EXIT_DURATION_MS);

    const backdropOpen = dialogBackdropMotion(false, 'zoom');
    const backdropClose = dialogBackdropMotion(true, 'zoom');
    expect(backdropOpen.animate).toEqual({ opacity: 1 });
    expect(backdropClose.animate).toEqual({ opacity: 0 });
    expect(backdropClose.ease).toEqual(DIALOG_ZOOM_EXIT_EASE);

    // Default modal preset remains untouched for non-cover dialogs.
    const defaultOpen = dialogPanelMotion(false, 'default');
    expect(defaultOpen.initial).toEqual({ opacity: 0, scale: 0.96, y: 10 });
  });

  it('renders pure centered scale zoom-in without vertical shift on DOM camera modals', () => {
    const modalHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <CameraModalView
          title="Patio Camera"
          view={CameraViewMode.Live}
          hasSelection={false}
          calendar={null}
          fill
          hasPtz={false}
          ptzOpen={false}
          settingsOpen={false}
          viewport={<div id="probe" />}
          overlayTimeline={null}
          eventsSheet={null}
          settingsPanel={null}
          onSelectView={() => undefined}
          onTogglePtz={() => undefined}
          onToggleFill={() => undefined}
          onToggleSettings={() => undefined}
          onDismissDrawers={() => undefined}
          onClose={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(modalHtml).toContain('transform:scale(0.93)');
    expect(modalHtml).toContain('transform-origin:50% 50%');
    expect(modalHtml).not.toContain('translate3d(0px, 10px, 0)');

    const overlayHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HausModalOverlay isOpen motion="zoom" onOpenChange={() => undefined}>
          <HausModalOverlay.Backdrop>
            <HausModalOverlay.Container size="cover">
              <HausModalOverlay.Dialog size="cover">
                <CameraCloseButton className="camera-close-trigger" onClose={() => undefined} />
              </HausModalOverlay.Dialog>
            </HausModalOverlay.Container>
          </HausModalOverlay.Backdrop>
        </HausModalOverlay>
      </HausUiProvider>,
    );
    expect(overlayHtml).toContain('transform:scale(0.93)');
    expect(overlayHtml).toContain('camera-close-trigger');
    expect(overlayHtml).not.toContain('translate3d(0px, 10px, 0)');
  });

  it('pauses contrast sampling during modal motion without resetting context', () => {
    const contrast = new CameraChromeContrast();
    const token = Symbol('frame');
    let notifications = 0;
    contrast.subscribe(() => {
      notifications += 1;
    });
    contrast.setViewport({ x: 0, y: 0, width: 100, height: 100 });
    contrast.setRegion('close', { x: 80, y: 0, width: 20, height: 20 });
    contrast.setPaused(true);
    const bright = new Uint8Array(4 * 4 * 4).fill(255);
    contrast.sample(token, { width: 4, height: 4, pixels: bright, format: 'rgba' }, 'cover', false);
    expect(contrast.hasSample()).toBe(false);
    expect(notifications).toBe(0);

    contrast.setPaused(false);
    contrast.sample(token, { width: 4, height: 4, pixels: bright, format: 'rgba' }, 'cover', false);
    expect(contrast.hasSample()).toBe(true);
    expect(notifications).toBe(1);
  });

  it.skipIf(process.platform !== 'darwin')(
    'animates zoom-in on open and plays smooth zoom-out when closing via X button in GPUIX',
    () => {
      const uiRoot = resolve(import.meta.dirname, '../..');
      const script = `
        import * as React from 'react';
        import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
        import { GPUIX_CONTENT_HOST } from './dist/gpui/host.js';
        import {
          CameraModalView,
          CameraVideo,
          CameraViewMode,
          cameraStageMediaStyle,
        } from './dist/components/index.js';
        import { HausUiProvider } from './dist/primitives/index.js';

        if (!hasNativeTestRenderer) {
          console.log(JSON.stringify({ skipped: true }));
          process.exit(0);
        }

        const h = React.createElement;
        const testRoot = createTestRoot({ width: 1200, height: 800 });
        try {
          let closeCalls = 0;
          let dismissCalls = 0;
          let videoMounts = 0;
          let videoUnmounts = 0;
          const framePixels = new Uint8Array(16 * 16 * 4).fill(180);
          const frameSource = async function* (signal) {
            videoMounts += 1;
            try {
              yield { width: 16, height: 16, pixels: framePixels, format: 'rgba' };
              await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            } finally {
              videoUnmounts += 1;
            }
          };
          const renderModal = (reducedMotion, onCloseOverride) =>
            h(
              HausUiProvider,
              { mode: 'dark', contentHost: GPUIX_CONTENT_HOST, viewport: { reducedMotion } },
              h(CameraModalView, {
                title: 'Front Door',
                view: CameraViewMode.Live,
                hasSelection: false,
                calendar: null,
                fill: true,
                hasPtz: false,
                ptzOpen: false,
                settingsOpen: false,
                viewport: h(CameraVideo, {
                  mode: 'live',
                  id: 'video-probe',
                  frameSource,
                  autoPlay: true,
                  fill: true,
                  ambilight: false,
                  style: cameraStageMediaStyle,
                }),
                overlayTimeline: null,
                eventsSheet: null,
                settingsPanel: null,
                onSelectView: () => undefined,
                onTogglePtz: () => undefined,
                onToggleFill: () => undefined,
                onToggleSettings: () => undefined,
                onDismissDrawers: () => { dismissCalls += 1; },
                onClose: onCloseOverride ?? (() => { closeCalls += 1; }),
              }),
            );

          testRoot.render(renderModal(false));
          testRoot.renderer.flush();
          const openBackdropPasses = testRoot.renderer.getPerfMetrics().backdropPasses;
          await new Promise((r) => setTimeout(r, 270));
          testRoot.renderer.flush();
          const mountsAfterEnterSettle = videoMounts;
          const unmountsAfterEnterSettle = videoUnmounts;
          const backdropOpen = testRoot.renderer.findByTestId('dialog-backdrop');
          const panelOpen = testRoot.renderer.findByTestId('dialog-panel');
          const closeBtn = testRoot.renderer.findByTestId('dialog-close');
          const openMotion = panelOpen?.customProps?.motion;
          const backdropOpenMotion = backdropOpen?.customProps?.motion;
          const btnBounds = testRoot.renderer.getElementBounds(closeBtn.id);
          const cx = btnBounds.x + btnBounds.width * 0.5;
          const cy = btnBounds.y + btnBounds.height * 0.5;

          // Clicking X starts zoom-out instead of immediately calling onClose or remounting video.
          testRoot.renderer.nativeSimulateClick(cx, cy, 0);
          testRoot.renderer.flush();
          const closeBackdropPasses = testRoot.renderer.getPerfMetrics().backdropPasses;
          const mountsDuringExit = videoMounts;
          const unmountsDuringExit = videoUnmounts;
          // Second rapid click during exit is ignored.
          testRoot.renderer.nativeSimulateClick(cx, cy, 0);
          testRoot.renderer.flush();
          const closeCallsImmediately = closeCalls;
          const dismissCallsDuringExit = dismissCalls;
          const backdropClosing = testRoot.renderer.findByTestId('dialog-backdrop');
          const panelClosing = testRoot.renderer.findByTestId('dialog-panel');
          const closeMotion = panelClosing?.customProps?.motion;
          const backdropCloseMotion = backdropClosing?.customProps?.motion;
          const panelPointerEventsWhileClosing = panelClosing?.style?.pointerEvents;
          const backdropPointerEventsWhileClosing = backdropClosing?.style?.pointerEvents;

          await new Promise((r) => setTimeout(r, 240));
          testRoot.renderer.flush();
          const closeCallsAfterExit = closeCalls;

          // Reduced motion closes immediately with zero exit wait.
          closeCalls = 0;
          testRoot.render(null);
          testRoot.render(renderModal(true));
          testRoot.renderer.flush();
          const closeBtnReduced = testRoot.renderer.findByTestId('dialog-close');
          const reducedBounds = testRoot.renderer.getElementBounds(closeBtnReduced.id);
          testRoot.renderer.nativeSimulateClick(
            reducedBounds.x + reducedBounds.width * 0.5,
            reducedBounds.y + reducedBounds.height * 0.5,
            0,
          );
          testRoot.renderer.flush();
          const closeCallsReducedImmediate = closeCalls;

          console.log(JSON.stringify({
            skipped: false,
            openInitial: openMotion?.initial,
            openAnimate: openMotion?.animate,
            openDuration: openMotion?.transition?.duration,
            openEase: openMotion?.transition?.ease,
            openBackdropPasses,
            mountsAfterEnterSettle,
            unmountsAfterEnterSettle,
            backdropOpenAnimate: backdropOpenMotion?.animate,
            closeCallsImmediately,
            dismissCallsDuringExit,
            closeAnimate: closeMotion?.animate,
            closeDuration: closeMotion?.transition?.duration,
            closeEase: closeMotion?.transition?.ease,
            closeBackdropPasses,
            mountsDuringExit,
            unmountsDuringExit,
            backdropCloseAnimate: backdropCloseMotion?.animate,
            backdropCloseEase: backdropCloseMotion?.transition?.ease,
            panelPointerEventsWhileClosing,
            backdropPointerEventsWhileClosing,
            closeCallsAfterExit,
            closeCallsReducedImmediate,
          }));
        } finally {
          testRoot.unmount();
        }
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: uiRoot,
        encoding: 'utf8',
        timeout: 15_000,
      });
      expect(result.status, `stderr:\n${result.stderr}\nstdout:\n${result.stdout}`).toBe(0);
      const line = result.stdout
        .trim()
        .split('\n')
        .reverse()
        .find((entry) => entry.startsWith('{'));
      expect(line).toBeDefined();
      const data = JSON.parse(line!) as Record<string, unknown>;
      if (data.skipped) return;
      expect(data.openInitial).toEqual({ opacity: 0, scale: 0.93 });
      expect(data.openAnimate).toEqual({ opacity: 1, scale: 1 });
      expect(data.openDuration).toBe(DIALOG_ZOOM_ENTER_DURATION_MS / 1000);
      expect(data.openEase).toEqual([...DIALOG_ZOOM_ENTER_EASE]);
      expect(data.openBackdropPasses).toBe(0);
      expect(data.mountsAfterEnterSettle).toBe(1);
      expect(data.unmountsAfterEnterSettle).toBe(0);
      expect(data.backdropOpenAnimate).toEqual({ opacity: 1 });
      expect(data.closeCallsImmediately).toBe(0);
      expect(data.dismissCallsDuringExit).toBe(1);
      expect(data.closeAnimate).toEqual({ opacity: 0, scale: 0.93 });
      expect(data.closeDuration).toBe(DIALOG_ZOOM_EXIT_DURATION_MS / 1000);
      expect(data.closeEase).toEqual([...DIALOG_ZOOM_EXIT_EASE]);
      expect(data.closeBackdropPasses).toBe(0);
      expect(data.mountsDuringExit).toBe(1);
      expect(data.unmountsDuringExit).toBe(0);
      expect(data.backdropCloseAnimate).toEqual({ opacity: 0 });
      expect(data.backdropCloseEase).toEqual([...DIALOG_ZOOM_EXIT_EASE]);
      expect(data.panelPointerEventsWhileClosing).toBe('none');
      expect(data.backdropPointerEventsWhileClosing).toBe('auto');
      expect(data.closeCallsAfterExit).toBe(1);
      expect(data.closeCallsReducedImmediate).toBe(1);
    },
    20_000,
  );
});
