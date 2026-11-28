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
