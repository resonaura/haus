/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export const DESKTOP_TRAFFIC_LIGHT_POSITION = {
  x: 22,
  y: 22,
} as const;

export const DESKTOP_TRAFFIC_LIGHT_GAP_PX = 8;

export const DESKTOP_WINDOW_BOUNDS = {
  width: 1440,
  height: 1000,
  minWidth: 900,
  minHeight: 640,
} as const;

export const DESKTOP_SIDEBAR_CHROME = {
  handleHeightPx: 45,
  trafficLightScrollTopPx: 7,
  fullscreenHandleHeightPx: 12,
  controlsInsetPx: 56,
  compactControlsInsetPx: 12,
} as const;

/**
 * Where window-control buttons overlay the client top bar (if at all).
 * - `'left'`: macOS traffic lights (`native-left`) or Linux YuzuOS / Kiwi / left-button CSD (`traffic-left`).
 * - `'right'`: Windows caption overlay (`native-right`) or Linux right-side CSD (`custom-right`).
 * - `'none'`: fullscreen, external OS titlebar (Windows/Linux SSD, tiling WMs), browser, or mobile.
 */
export type WindowControlsPlacement = 'left' | 'right' | 'none';

export type DesktopWindowControlsMode =
  WindowControlsPlacement | 'native-left' | 'traffic-left' | 'native-right' | 'custom-right';

export interface SafeAreaInsets {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

export interface WindowChromeSafeArea {
  readonly controls: WindowControlsPlacement;
  readonly topBarHeightPx: number;
  readonly topInsetPx: number;
  readonly leftInsetPx: number;
  readonly rightInsetPx: number;
  readonly bottomInsetPx: number;
}

export const DESKTOP_WINDOW_CONTROLS_CLEARANCE = {
  leftWidthPx: DESKTOP_TRAFFIC_LIGHT_POSITION.x + 86,
  leftBarHeightPx: DESKTOP_SIDEBAR_CHROME.controlsInsetPx,
  rightWidthPx: 148,
  rightBarHeightPx: 52,
  noneBarHeightPx: 52,
} as const;

export function resolveWindowControlsPlacement(
  controls: DesktopWindowControlsMode | undefined,
  fullscreen = false,
): WindowControlsPlacement {
  if (fullscreen || !controls || controls === 'none') return 'none';
  if (controls === 'left' || controls === 'native-left' || controls === 'traffic-left') {
    return 'left';
  }
  if (controls === 'right' || controls === 'native-right' || controls === 'custom-right') {
    return 'right';
  }
  return 'none';
}

export function resolveWindowChromeSafeArea(
  options: {
    readonly windowControls?: DesktopWindowControlsMode;
    readonly trafficLights?: boolean;
    readonly fullscreen?: boolean;
    readonly compact?: boolean;
    readonly narrow?: boolean;
    readonly safeArea?: SafeAreaInsets;
  } = {},
): WindowChromeSafeArea {
  const mode: DesktopWindowControlsMode =
    options.windowControls ?? (options.trafficLights ? 'left' : 'none');
  const controls = resolveWindowControlsPlacement(mode, options.fullscreen);
  const baseSidePad = options.narrow ? 16 : options.compact ? 20 : 28;
  const safeTop = Math.max(0, Math.round(options.safeArea?.top ?? 0));
  const safeLeft = Math.max(0, Math.round(options.safeArea?.left ?? 0));
  const safeRight = Math.max(0, Math.round(options.safeArea?.right ?? 0));
  const safeBottom = Math.max(0, Math.round(options.safeArea?.bottom ?? 0));

  const leftInsetPx =
    controls === 'left'
      ? Math.max(DESKTOP_WINDOW_CONTROLS_CLEARANCE.leftWidthPx, safeLeft + 16)
      : Math.max(baseSidePad, safeLeft + 16);
  const rightInsetPx =
    controls === 'right'
      ? Math.max(DESKTOP_WINDOW_CONTROLS_CLEARANCE.rightWidthPx, safeRight + 16)
      : Math.max(baseSidePad, safeRight + 16);
  const baseBarHeight =
    controls === 'left'
      ? DESKTOP_WINDOW_CONTROLS_CLEARANCE.leftBarHeightPx
      : controls === 'right'
        ? DESKTOP_WINDOW_CONTROLS_CLEARANCE.rightBarHeightPx
        : DESKTOP_WINDOW_CONTROLS_CLEARANCE.noneBarHeightPx;

  return {
    controls,
    topBarHeightPx: baseBarHeight + safeTop,
    topInsetPx: (controls === 'left' ? 10 : 8) + safeTop,
    leftInsetPx,
    rightInsetPx,
    bottomInsetPx: safeBottom,
  };
}
