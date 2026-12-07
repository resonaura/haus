/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { GpuixRenderer, WindowOptions } from '@gpuix/native';
import {
  DESKTOP_TRAFFIC_LIGHT_POSITION,
  DESKTOP_WINDOW_BOUNDS,
  type WindowControlsPlacement,
} from '@haus/ui/tokens';
import type { SidebarMaterial, WindowChrome } from '../shared/native.js';

export type WindowControlAction = 'close' | 'minimize' | 'maximize' | 'fullscreen' | 'activate';

export type WindowControlHost = Pick<
  GpuixRenderer,
  'minimizeWindow' | 'zoomWindow' | 'toggleFullscreen' | 'activateWindow' | 'setWindowTitle'
> & {
  closeWindow(): Promise<void> | void;
};

export interface GpuiWindowChromeOptions {
  readonly title?: string;
  readonly width?: number;
  readonly height?: number;
  readonly minWidth?: number;
  readonly minHeight?: number;
  readonly maximized?: boolean;
  readonly fullscreen?: boolean;
  readonly focus?: boolean;
  readonly show?: boolean;
  readonly dark?: boolean;
  readonly reduceTransparency?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly linuxMaterial?: SidebarMaterial;
  readonly linuxTrafficLights?: boolean;
}

export function resolveGpuiWindowBackground(options: {
  readonly platform?: NodeJS.Platform;
  readonly reduceTransparency?: boolean;
  readonly linuxMaterial?: SidebarMaterial;
}): 'opaque' | 'transparent' | 'blurred' {
  if (options.reduceTransparency) return 'opaque';
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') return 'transparent';
  if (platform === 'win32') return 'blurred';
  if (platform === 'linux' && options.linuxMaterial && options.linuxMaterial !== 'none') {
    return 'transparent';
  }
  return 'opaque';
}

export function buildGpuiWindowOptions(options: GpuiWindowChromeOptions = {}): WindowOptions {
  const platform = options.platform ?? process.platform;
  const windowBackground = resolveGpuiWindowBackground(options);
  return {
    title: options.title ?? 'Haus',
    appName: 'Haus',
    appId: 'app.haus.desktop',
    width: options.width ?? DESKTOP_WINDOW_BOUNDS.width,
    height: options.height ?? DESKTOP_WINDOW_BOUNDS.height,
    minWidth: options.minWidth ?? DESKTOP_WINDOW_BOUNDS.minWidth,
    minHeight: options.minHeight ?? DESKTOP_WINDOW_BOUNDS.minHeight,
    ...(options.maximized !== undefined ? { maximized: options.maximized } : {}),
    ...(options.fullscreen !== undefined ? { fullscreen: options.fullscreen } : {}),
    focus: options.focus ?? true,
    show: options.show ?? true,
    titlebarTransparent: platform === 'darwin',
    windowBackground,
    ...(platform === 'darwin'
      ? {
          trafficLightX: DESKTOP_TRAFFIC_LIGHT_POSITION.x,
          trafficLightY: DESKTOP_TRAFFIC_LIGHT_POSITION.y,
        }
      : {}),
  };
}

export function resolveDesktopWindowChrome(
  options: {
    readonly platform?: NodeJS.Platform;
    readonly maximized?: boolean;
    readonly fullscreen?: boolean;
    readonly focused?: boolean;
    readonly linuxTrafficLights?: boolean;
  } = {},
): WindowChrome {
  const raw = options.platform ?? process.platform;
  const platform: WindowChrome['platform'] =
    raw === 'darwin' || raw === 'win32' || raw === 'linux' ? raw : 'other';
  const controls: WindowChrome['controls'] =
    platform === 'darwin'
      ? 'native-left'
      : platform === 'win32'
        ? 'native-right'
        : options.linuxTrafficLights
          ? 'traffic-left'
          : 'custom-right';
  return {
    platform,
    controls,
    maximized: Boolean(options.maximized),
    fullscreen: Boolean(options.fullscreen),
    focused: options.focused ?? true,
  };
}

/**
 * Parses a GNOME/GTK/XDG `button-layout` string (e.g. `"close,minimize,maximize:"`
 * or `":minimize,maximize,close"`) to identify which edge hosts window buttons.
 */
export function parseLinuxButtonLayoutSide(layout: string): WindowControlsPlacement {
  const clean = layout.replace(/^['"]|['"]$/g, '').trim();
  if (!clean) return 'none';
  const [leftRaw = '', rightRaw = ''] = clean.split(':');
  const hasControl = (segment: string) =>
    segment
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .some((item) => item === 'close' || item === 'minimize' || item === 'maximize');
  if (hasControl(leftRaw)) return 'left';
  if (hasControl(rightRaw)) return 'right';
  return 'none';
}

/**
 * Resolves where overlaid window controls sit inside the GPUIX client rect on any OS:
 * - macOS transparent titlebar -> `'left'`
 * - Linux YuzuOS / Kiwi overlay -> `'left'`
 * - Linux CSD (`titlebarTransparent`) -> follows `button-layout` (left, right, or none)
 * - Windows transparent titlebar -> `'right'`
 * - Fullscreen, external OS/WM titlebar (KDE/Hyprland/Sway/Windows SSD), web -> `'none'`
 */
export function resolveGpuiWindowControlsPlacement(
  options: {
    readonly platform?: NodeJS.Platform;
    readonly fullscreen?: boolean;
    readonly titlebarTransparent?: boolean;
    readonly linuxTrafficLights?: boolean;
    readonly linuxButtonLayout?: string;
  } = {},
): WindowControlsPlacement {
  if (options.fullscreen) return 'none';
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') {
    return options.titlebarTransparent === false ? 'none' : 'left';
  }
  if (platform === 'linux') {
    if (options.linuxTrafficLights) return 'left';
    if (options.titlebarTransparent) {
      return options.linuxButtonLayout
        ? parseLinuxButtonLayoutSide(options.linuxButtonLayout)
        : 'right';
    }
    return 'none';
  }
  if (platform === 'win32') {
    return options.titlebarTransparent ? 'right' : 'none';
  }
  return 'none';
}

export class WindowControlsController {
  constructor(private readonly host: WindowControlHost) {}

  async perform(action: WindowControlAction): Promise<void> {
    switch (action) {
      case 'close':
        await this.host.closeWindow();
        return;
      case 'minimize':
        this.host.minimizeWindow();
        return;
      case 'maximize':
        this.host.zoomWindow();
        return;
      case 'fullscreen':
        this.host.toggleFullscreen();
        return;
      case 'activate':
        this.host.activateWindow();
        return;
    }
  }

  setTitle(title: string): void {
    const clean = title.trim().slice(0, 140) || 'Haus';
    this.host.setWindowTitle(clean);
  }
}
