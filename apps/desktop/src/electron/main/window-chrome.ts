/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  nativeTheme,
  systemPreferences,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
} from 'electron';
import { DESKTOP_WINDOW_BOUNDS, type DesktopWindowControlsMode } from '@haus/ui/tokens';
import type { ElectronWindowChrome } from '../shared/electron-bridge.js';
import { LinuxShellMaterial } from '../../platform/linux/shell-material.js';
import {
  readLinuxWindowControls,
  watchKiwiControls,
} from '../../platform/linux/window-controls.js';
import {
  applyWindowsAcrylicFallback,
  applyWindowsRoundedCorners,
  suspendWindowsAcrylic,
} from '../../platform/windows/acrylic.js';

function readReducedTransparency(): boolean {
  if (process.platform === 'darwin') {
    try {
      return Boolean(
        (
          systemPreferences as { getUserDefault?: (key: string, type: string) => unknown }
        ).getUserDefault?.('reduceTransparency', 'boolean'),
      );
    } catch {
      return false;
    }
  }
  return false;
}

function resolveControlsMode(
  platform: NodeJS.Platform,
  fullscreen: boolean,
  linuxTrafficLights: boolean,
): DesktopWindowControlsMode {
  if (fullscreen) return 'none';
  if (platform === 'darwin') return 'native-left';
  if (platform === 'win32') return 'custom-right';
  if (linuxTrafficLights) return 'traffic-left';
  return 'none';
}

export class ElectronWindowChromeController {
  private linuxMaterial?: LinuxShellMaterial;
  private stopKiwiWatch?: () => void;
  private linuxTrafficLights = false;
  private material: ElectronWindowChrome['material'] = 'none';
  private window?: BrowserWindow;
  private readonly listeners = new Set<(chrome: ElectronWindowChrome) => void>();

  async prepareWindowOptions(preloadPath: string): Promise<BrowserWindowConstructorOptions> {
    const reducedTransparency = readReducedTransparency();
    const dark = nativeTheme.shouldUseDarkColors;

    if (process.platform === 'linux') {
      const controls = await readLinuxWindowControls().catch(() => ({ enabled: false }));
      this.linuxTrafficLights = controls.enabled;
    }

    const base: BrowserWindowConstructorOptions = {
      width: DESKTOP_WINDOW_BOUNDS.width,
      height: DESKTOP_WINDOW_BOUNDS.height,
      minWidth: DESKTOP_WINDOW_BOUNDS.minWidth,
      minHeight: DESKTOP_WINDOW_BOUNDS.minHeight,
      title: 'Haus',
      show: false,
      backgroundColor: dark ? '#0e0e10' : '#f6f5f1',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
      },
    };

    if (process.platform === 'darwin') {
      this.material = reducedTransparency ? 'none' : 'vibrancy';
      return {
        ...base,
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 16, y: 17 },
        ...(reducedTransparency
          ? {}
          : {
              transparent: true,
              backgroundColor: '#00000000',
              vibrancy: 'under-window',
              visualEffectState: 'followWindow',
            }),
      };
    }

    if (process.platform === 'win32') {
      this.material = reducedTransparency ? 'none' : 'acrylic';
      return {
        ...base,
        frame: false,
        ...(reducedTransparency ? {} : { backgroundColor: '#00000000' }),
      };
    }

    return base;
  }

  attach(window: BrowserWindow): void {
    this.window = window;

    if (process.platform === 'win32' && this.material === 'acrylic') {
      const version = process.getSystemVersion();
      applyWindowsRoundedCorners(window, version);
      const ok = applyWindowsAcrylicFallback(
        window,
        version,
        undefined,
        nativeTheme.shouldUseDarkColors,
      );
      if (!ok) this.material = 'none';
    }

    if (process.platform === 'linux') {
      this.linuxMaterial = new LinuxShellMaterial((material) => {
        this.material = material;
        this.emit();
      });
      void this.linuxMaterial.start();
      this.stopKiwiWatch = watchKiwiControls((enabled) => {
        if (this.linuxTrafficLights !== enabled) {
          this.linuxTrafficLights = enabled;
          this.emit();
        }
      });
    }

    const emit = () => this.emit();
    window.on('enter-full-screen', emit);
    window.on('leave-full-screen', emit);
    window.on('maximize', emit);
    window.on('unmaximize', emit);
    nativeTheme.on('updated', emit);
    window.once('closed', () => {
      nativeTheme.removeListener('updated', emit);
      this.dispose();
    });
  }

  getSnapshot(): ElectronWindowChrome {
    const fullscreen = Boolean(
      this.window && !this.window.isDestroyed() && this.window.isFullScreen(),
    );
    const maximized = Boolean(
      this.window && !this.window.isDestroyed() && this.window.isMaximized(),
    );
    const controls = resolveControlsMode(process.platform, fullscreen, this.linuxTrafficLights);
    return {
      platform: process.platform,
      controls,
      trafficLights: process.platform === 'darwin' || this.linuxTrafficLights,
      fullscreen,
      maximized,
      dark: nativeTheme.shouldUseDarkColors,
      reducedTransparency: readReducedTransparency(),
      material: this.material,
    };
  }

  subscribe(listener: (chrome: ElectronWindowChrome) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  perform(action: 'close' | 'minimize' | 'maximize' | 'fullscreen'): void {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    if (action === 'close') win.close();
    else if (action === 'minimize') win.minimize();
    else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === 'fullscreen') {
      win.setFullScreen(!win.isFullScreen());
    }
  }

  suspendForRecovery(): void {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    if (process.platform === 'win32') suspendWindowsAcrylic(win);
  }

  dispose(): void {
    this.linuxMaterial?.dispose();
    this.linuxMaterial = undefined;
    this.stopKiwiWatch?.();
    this.stopKiwiWatch = undefined;
    this.listeners.clear();
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) listener(snap);
  }
}
