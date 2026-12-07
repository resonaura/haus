/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { DESKTOP_TRAFFIC_LIGHT_POSITION, DESKTOP_WINDOW_BOUNDS } from '@haus/ui/tokens';
import {
  buildGpuiWindowOptions,
  parseLinuxButtonLayoutSide,
  resolveDesktopWindowChrome,
  resolveGpuiWindowBackground,
  resolveGpuiWindowControlsPlacement,
  WindowControlsController,
} from './window-controls.js';

describe('GPUIX window controls & chrome options', () => {
  it('picks native material backgrounds per OS and unifies geometry + traffic lights with Electron', () => {
    expect(resolveGpuiWindowBackground({ platform: 'darwin' })).toBe('transparent');
    expect(resolveGpuiWindowBackground({ platform: 'win32' })).toBe('blurred');
    expect(resolveGpuiWindowBackground({ platform: 'linux', linuxMaterial: 'hyprland-blur' })).toBe(
      'transparent',
    );
    expect(resolveGpuiWindowBackground({ platform: 'linux', linuxMaterial: 'none' })).toBe(
      'opaque',
    );
    expect(resolveGpuiWindowBackground({ platform: 'darwin', reduceTransparency: true })).toBe(
      'opaque',
    );

    const macOpts = buildGpuiWindowOptions({ platform: 'darwin' });
    expect(macOpts.titlebarTransparent).toBe(true);
    expect(macOpts.trafficLightX).toBe(DESKTOP_TRAFFIC_LIGHT_POSITION.x);
    expect(macOpts.trafficLightY).toBe(DESKTOP_TRAFFIC_LIGHT_POSITION.y);
    expect(macOpts.width).toBe(DESKTOP_WINDOW_BOUNDS.width);
    expect(macOpts.height).toBe(DESKTOP_WINDOW_BOUNDS.height);
    expect(macOpts.minWidth).toBe(DESKTOP_WINDOW_BOUNDS.minWidth);
    expect(macOpts.minHeight).toBe(DESKTOP_WINDOW_BOUNDS.minHeight);

    const fsOpts = buildGpuiWindowOptions({
      platform: 'darwin',
      maximized: true,
      fullscreen: true,
    });
    expect(fsOpts.maximized).toBe(true);
    expect(fsOpts.fullscreen).toBe(true);
  });

  it('resolves cross-platform window control layouts and dispatches actions', async () => {
    expect(resolveDesktopWindowChrome({ platform: 'darwin' }).controls).toBe('native-left');
    expect(resolveDesktopWindowChrome({ platform: 'win32' }).controls).toBe('native-right');
    expect(
      resolveDesktopWindowChrome({ platform: 'linux', linuxTrafficLights: true }).controls,
    ).toBe('traffic-left');
    expect(
      resolveDesktopWindowChrome({ platform: 'linux', linuxTrafficLights: false }).controls,
    ).toBe('custom-right');

    const called: string[] = [];
    const controller = new WindowControlsController({
      minimizeWindow: () => {
        called.push('minimize');
      },
      zoomWindow: () => {
        called.push('maximize');
      },
      toggleFullscreen: () => {
        called.push('fullscreen');
      },
      activateWindow: () => {
        called.push('activate');
      },
      setWindowTitle: (title) => {
        called.push(`title:${title}`);
      },
      closeWindow: () => {
        called.push('close');
      },
    });
    await controller.perform('minimize');
    await controller.perform('maximize');
    await controller.perform('fullscreen');
    await controller.perform('activate');
    await controller.perform('close');
    controller.setTitle('  Living Room · Haus  ');
    expect(called).toEqual([
      'minimize',
      'maximize',
      'fullscreen',
      'activate',
      'close',
      'title:Living Room · Haus',
    ]);
  });

  it('resolves adaptive GPUI window control placement across macOS, YuzuOS Linux, other Linux DEs, Windows, and fullscreen', () => {
    expect(parseLinuxButtonLayoutSide('close,minimize,maximize:')).toBe('left');
    expect(parseLinuxButtonLayoutSide('close,minimize,maximize:appmenu')).toBe('left');
    expect(parseLinuxButtonLayoutSide(':minimize,maximize,close')).toBe('right');
    expect(parseLinuxButtonLayoutSide('appmenu:close')).toBe('right');
    expect(parseLinuxButtonLayoutSide(':')).toBe('none');
    expect(parseLinuxButtonLayoutSide('')).toBe('none');

    expect(
      resolveGpuiWindowControlsPlacement({ platform: 'darwin', titlebarTransparent: true }),
    ).toBe('left');
    expect(
      resolveGpuiWindowControlsPlacement({
        platform: 'darwin',
        titlebarTransparent: true,
        fullscreen: true,
      }),
    ).toBe('none');
    expect(
      resolveGpuiWindowControlsPlacement({ platform: 'linux', linuxTrafficLights: true }),
    ).toBe('left');
    expect(
      resolveGpuiWindowControlsPlacement({
        platform: 'linux',
        linuxTrafficLights: false,
        titlebarTransparent: false,
      }),
    ).toBe('none');
    expect(
      resolveGpuiWindowControlsPlacement({
        platform: 'linux',
        titlebarTransparent: true,
        linuxButtonLayout: ':minimize,maximize,close',
      }),
    ).toBe('right');
    expect(
      resolveGpuiWindowControlsPlacement({
        platform: 'linux',
        titlebarTransparent: true,
        linuxButtonLayout: 'close,minimize,maximize:',
      }),
    ).toBe('left');
    expect(
      resolveGpuiWindowControlsPlacement({ platform: 'win32', titlebarTransparent: true }),
    ).toBe('right');
    expect(
      resolveGpuiWindowControlsPlacement({ platform: 'win32', titlebarTransparent: false }),
    ).toBe('none');
  });
});
