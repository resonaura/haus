/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { colorToken, type SemanticColorToken } from '../../../ir/geometry.js';
import type { UiTheme } from '../../../ir/node.js';
import { resolveColorToSrgb } from '../../../renderers/contract.js';

export interface StagePalette {
  readonly isDark: boolean;
  readonly clearColor: number;
  readonly floorColor: number;
  readonly floorEdgeColor: number;
  readonly ringColor: number;
  readonly gridColor: number;
  readonly shadowColor: number;
  readonly cabinetAssigned: number;
  readonly cabinetIdle: number;
  readonly baffleColor: number;
  readonly fabricColor: number;
  readonly coneColor: number;
  readonly metalColor: number;
  readonly woodConsoleColor: number;
  readonly sofaColor: number;
  readonly sofaCushionColor: number;
  readonly screenFrameColor: number;
  readonly screenGlassColor: number;
  readonly accentPrimary: number;
  readonly accentSuccess: number;
  readonly accentCritical: number;
  readonly signature: string;
}

type Rgb = readonly [number, number, number];

function readRgb(theme: UiTheme, token: SemanticColorToken): Rgb {
  const [r, g, b] = resolveColorToSrgb(colorToken(token), theme);
  return [r, g, b];
}

function rgbToHex(rgb: Rgb): number {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0])));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1])));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2])));
  return (r << 16) | (g << 8) | b;
}

function mixRgb(a: Rgb, b: Rgb, ratio: number): Rgb {
  const t = Math.max(0, Math.min(1, ratio));
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function shiftLightness(rgb: Rgb, delta: number): Rgb {
  if (delta >= 0) return mixRgb(rgb, [255, 255, 255], delta);
  return mixRgb(rgb, [0, 0, 0], -delta);
}

function chromaSpread(rgb: Rgb): number {
  return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]);
}

/**
 * Derives every 3D acoustic room & speaker material color directly from the active Haus `UiTheme`.
 * Automatically matches Dark, Light, Graphite, Warm Stone, Ocean, and any custom theme tokens.
 */
export function deriveStagePalette(theme: UiTheme): StagePalette {
  const isDark = theme.mode === 'dark';
  const bg = readRgb(theme, 'background');
  const surface = readRgb(theme, 'surface');
  const surfaceSec = readRgb(theme, 'surfaceSecondary');
  const border = readRgb(theme, 'border');
  const ink = readRgb(theme, 'textPrimary');
  const muted = readRgb(theme, 'textMuted');
  const themeAccent = readRgb(theme, 'accent');
  const themeInfo = readRgb(theme, 'info');
  const themeSuccess = readRgb(theme, 'success');
  const themeCritical = readRgb(theme, 'critical');

  // Monochrome themes (Haus, Graphite) have near-zero chroma on `accent`; use `info` as crisp
  // highlight for 3D active selection while preserving chromatic accents (Warm Stone, Ocean, etc.).
  const accentSource = chromaSpread(themeAccent) >= 18 ? themeAccent : themeInfo;

  // Match card surface seamlessly so the 3D stage feels carved straight into the active Haus surface.
  const clearRgb = isDark ? mixRgb(surfaceSec, bg, 0.22) : mixRgb(surfaceSec, surface, 0.35);
  const floorRgb = isDark ? shiftLightness(clearRgb, 0.045) : shiftLightness(clearRgb, -0.045);
  const floorEdgeRgb = isDark ? shiftLightness(floorRgb, 0.06) : shiftLightness(floorRgb, -0.06);
  const gridRgb = isDark ? mixRgb(border, muted, 0.25) : mixRgb(border, muted, 0.32);
  const ringRgb = isDark ? mixRgb(border, ink, 0.22) : mixRgb(border, ink, 0.24);
  const shadowRgb: Rgb = isDark ? [0, 0, 0] : mixRgb(clearRgb, [18, 20, 24], 0.45);

  const cabinetAssignedRgb = isDark ? mixRgb(surface, ink, 0.14) : mixRgb(ink, surface, 0.18);
  const cabinetIdleRgb = isDark ? mixRgb(surface, bg, 0.12) : mixRgb(muted, surface, 0.34);
  const baffleRgb = isDark
    ? shiftLightness(cabinetAssignedRgb, -0.45)
    : shiftLightness(cabinetAssignedRgb, -0.25);
  const fabricRgb = isDark
    ? mixRgb(cabinetAssignedRgb, ink, 0.08)
    : mixRgb(surfaceSec, muted, 0.28);
  const coneRgb = isDark ? mixRgb(surface, ink, 0.1) : mixRgb(ink, surface, 0.28);
  const metalRgb = isDark ? mixRgb(muted, ink, 0.42) : mixRgb(muted, surface, 0.35);
  const woodConsoleRgb = isDark
    ? mixRgb(surfaceSec, [72, 58, 46], 0.38)
    : mixRgb(surfaceSec, [176, 154, 130], 0.42);
  const sofaRgb = isDark ? mixRgb(surfaceSec, ink, 0.09) : mixRgb(surfaceSec, muted, 0.24);
  const sofaCushionRgb = isDark ? mixRgb(sofaRgb, ink, 0.07) : mixRgb(surface, sofaRgb, 0.55);
  const screenFrameRgb = isDark ? shiftLightness(surface, -0.35) : mixRgb(ink, surface, 0.14);
  const screenGlassRgb = isDark ? mixRgb(bg, surface, 0.22) : mixRgb(ink, surface, 0.14);

  const clearColor = rgbToHex(clearRgb);
  const floorColor = rgbToHex(floorRgb);
  const floorEdgeColor = rgbToHex(floorEdgeRgb);
  const ringColor = rgbToHex(ringRgb);
  const gridColor = rgbToHex(gridRgb);
  const shadowColor = rgbToHex(shadowRgb);
  const cabinetAssigned = rgbToHex(cabinetAssignedRgb);
  const cabinetIdle = rgbToHex(cabinetIdleRgb);
  const baffleColor = rgbToHex(baffleRgb);
  const fabricColor = rgbToHex(fabricRgb);
  const coneColor = rgbToHex(coneRgb);
  const metalColor = rgbToHex(metalRgb);
  const woodConsoleColor = rgbToHex(woodConsoleRgb);
  const sofaColor = rgbToHex(sofaRgb);
  const sofaCushionColor = rgbToHex(sofaCushionRgb);
  const screenFrameColor = rgbToHex(screenFrameRgb);
  const screenGlassColor = rgbToHex(screenGlassRgb);
  const accentPrimary = rgbToHex(accentSource);
  const accentSuccess = rgbToHex(themeSuccess);
  const accentCritical = rgbToHex(themeCritical);

  const signature = `${isDark ? 'd' : 'l'}:${clearColor.toString(16)}:${accentPrimary.toString(16)}:${floorColor.toString(16)}`;

  return {
    isDark,
    clearColor,
    floorColor,
    floorEdgeColor,
    ringColor,
    gridColor,
    shadowColor,
    cabinetAssigned,
    cabinetIdle,
    baffleColor,
    fabricColor,
    coneColor,
    metalColor,
    woodConsoleColor,
    sofaColor,
    sofaCushionColor,
    screenFrameColor,
    screenGlassColor,
    accentPrimary,
    accentSuccess,
    accentCritical,
    signature,
  };
}
