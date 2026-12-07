/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { colorToken, oklch, rgba } from '../../ir/geometry.js';
import type { UiTheme } from '../../ir/node.js';
import { formatRgba, oklchToRgba, resolveChartColor, withChartAlpha } from './color.js';
import type { ChartColorInput, ChartPalettePreset, ChartThemeOverrides } from './types.js';

export {
  contrastInkForFill,
  formatRgba,
  mixChartColors,
  oklchToRgba,
  parseCssToRgba,
  resolveChartColor,
  resolveThresholdColor,
  withChartAlpha,
  type RgbaChannels,
} from './color.js';

export interface ResolvedChartTheme {
  readonly mode: 'dark' | 'light';
  readonly accent: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly grid: string;
  readonly axis: string;
  readonly crosshair: string;
  readonly surface: string;
  readonly card: string;
  readonly positive: string;
  readonly negative: string;
  readonly warning: string;
  readonly info: string;
  readonly neutral: string;
  readonly offline: string;
  /** Mode-calibrated shared app spectrum colors sourced from `UiTheme`. */
  readonly spectrum: {
    readonly blue: string;
    readonly cyan: string;
    readonly teal: string;
    readonly green: string;
    readonly yellow: string;
    readonly amber: string;
    readonly orange: string;
    readonly red: string;
    readonly rose: string;
    readonly violet: string;
  };
  readonly palette: readonly string[];
  readonly fontSans: string;
  readonly fontMono: string;
}

/** Resolves a chart palette preset directly from the active `UiTheme` spectrum & series tokens. */
function buildPresetPalette(preset: ChartPalettePreset, theme: UiTheme): readonly string[] {
  const dark = theme.mode === 'dark';
  const accentVal = theme.color('accent');
  const tokenCss = (
    name: Parameters<UiTheme['color']>[0],
    fallback = dark ? '#e5e5ea' : '#1c1c1e',
  ) => resolveChartColor(colorToken(name), theme, fallback);

  switch (preset) {
    case 'monochrome': {
      const levels = dark
        ? [0.92, 0.76, 0.62, 0.5, 0.84, 0.68, 0.55, 0.42]
        : [0.22, 0.38, 0.52, 0.64, 0.3, 0.46, 0.58, 0.7];
      const baseHue = accentVal.kind === 'oklch' ? accentVal.h : 0;
      const baseChroma = accentVal.kind === 'oklch' ? Math.min(0.015, accentVal.c * 0.2) : 0;
      return levels.map((l) => formatRgba(oklchToRgba(l, baseChroma, baseHue, 1)));
    }
    case 'vivid': {
      const vividHues = [250, 152, 54, 286, 206, 354, 86, 44];
      return vividHues.map((h) => formatRgba(oklchToRgba(dark ? 0.74 : 0.56, 0.19, h, 1)));
    }
    case 'thermal':
      return [
        tokenCss('hueBlue'),
        tokenCss('hueCyan'),
        tokenCss('hueTeal'),
        tokenCss('hueGreen'),
        tokenCss('hueYellow'),
        tokenCss('hueAmber'),
        tokenCss('hueOrange'),
        tokenCss('hueRed'),
      ];
    case 'ocean':
      return [
        tokenCss('hueBlue'),
        tokenCss('hueCyan'),
        tokenCss('hueTeal'),
        tokenCss('hueViolet'),
        tokenCss('hueGreen'),
        tokenCss('info'),
        tokenCss('hueRose'),
        tokenCss('hueAmber'),
      ];
    case 'earth':
      return [
        tokenCss('hueAmber'),
        tokenCss('hueGreen'),
        tokenCss('hueOrange'),
        tokenCss('hueYellow'),
        tokenCss('hueTeal'),
        tokenCss('hueRed'),
        tokenCss('hueCyan'),
        tokenCss('hueViolet'),
      ];
    case 'apple':
      return [
        tokenCss('hueBlue'),
        tokenCss('hueGreen'),
        tokenCss('hueAmber'),
        tokenCss('hueViolet'),
        tokenCss('hueCyan'),
        tokenCss('hueRose'),
        tokenCss('hueYellow'),
        tokenCss('hueOrange'),
      ];
    case 'theme':
    default: {
      const series = theme.chartSeries();
      return series.map((entry, idx) =>
        resolveChartColor(entry, theme, tokenCss(`chart${((idx % 8) + 1) as 1}`)),
      );
    }
  }
}

/** Resolves complete theme-aware chart styling, honoring user theme settings + optional overrides. */
export function resolveChartTheme(
  theme: UiTheme,
  overrides?: ChartThemeOverrides,
): ResolvedChartTheme {
  const dark = theme.mode === 'dark';
  const defaultPalette =
    overrides?.palette === undefined
      ? buildPresetPalette('theme', theme)
      : typeof overrides.palette === 'string'
        ? buildPresetPalette(overrides.palette, theme)
        : overrides.palette.map((c, idx) =>
            resolveChartColor(c, theme, buildPresetPalette('theme', theme)[idx % 8]!),
          );

  const accent = resolveChartColor(
    overrides?.accent,
    theme,
    defaultPalette[0] ?? resolveChartColor(colorToken('accent'), theme, '#3b82f6'),
  );
  const textPrimary = resolveChartColor(
    colorToken('textPrimary'),
    theme,
    dark ? '#f5f5f7' : '#1d1d1f',
  );
  const textSecondary = resolveChartColor(
    colorToken('textSecondary'),
    theme,
    dark ? '#c7c7cc' : '#48484a',
  );
  const textMuted = resolveChartColor(
    overrides?.labelColor ?? colorToken('textMuted'),
    theme,
    dark ? '#8e8e93' : '#6e6e73',
  );
  const grid = resolveChartColor(
    overrides?.gridColor ?? colorToken('chartGrid'),
    theme,
    dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.075)',
  );
  const axis = resolveChartColor(
    overrides?.axisColor ?? colorToken('chartAxis'),
    theme,
    dark ? 'rgba(255, 255, 255, 0.15)' : 'rgba(0, 0, 0, 0.14)',
  );
  const crosshair = resolveChartColor(
    overrides?.crosshairColor ?? colorToken('chartCrosshair'),
    theme,
    dark ? 'rgba(255, 255, 255, 0.34)' : 'rgba(0, 0, 0, 0.28)',
  );

  const spectrum = {
    blue: resolveChartColor(colorToken('hueBlue'), theme, '#3b82f6'),
    cyan: resolveChartColor(colorToken('hueCyan'), theme, '#06b6d4'),
    teal: resolveChartColor(colorToken('hueTeal'), theme, '#14b8a6'),
    green: resolveChartColor(colorToken('hueGreen'), theme, '#10b981'),
    yellow: resolveChartColor(colorToken('hueYellow'), theme, '#eab308'),
    amber: resolveChartColor(colorToken('hueAmber'), theme, '#f59e0b'),
    orange: resolveChartColor(colorToken('hueOrange'), theme, '#f97316'),
    red: resolveChartColor(colorToken('hueRed'), theme, '#ef4444'),
    rose: resolveChartColor(colorToken('hueRose'), theme, '#f43f5e'),
    violet: resolveChartColor(colorToken('hueViolet'), theme, '#a855f7'),
  };

  return {
    mode: theme.mode,
    accent,
    textPrimary,
    textSecondary,
    textMuted,
    grid,
    axis,
    crosshair,
    surface: resolveChartColor(
      overrides?.backgroundColor ?? colorToken('surface'),
      theme,
      dark ? '#1c1c1e' : '#ffffff',
    ),
    card: resolveChartColor(colorToken('card'), theme, dark ? '#1c1c1e' : '#ffffff'),
    positive: resolveChartColor(
      overrides?.positiveColor ?? colorToken('success'),
      theme,
      spectrum.green,
    ),
    negative: resolveChartColor(
      overrides?.negativeColor ?? colorToken('critical'),
      theme,
      spectrum.red,
    ),
    warning: resolveChartColor(colorToken('warning'), theme, spectrum.amber),
    info: resolveChartColor(colorToken('info'), theme, spectrum.blue),
    neutral: resolveChartColor(
      overrides?.neutralColor ?? colorToken('offline'),
      theme,
      dark ? '#6e6e73' : '#a1a1aa',
    ),
    offline: resolveChartColor(
      colorToken('offline'),
      theme,
      dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.12)',
    ),
    spectrum,
    palette: defaultPalette.length > 0 ? defaultPalette : [accent],
    fontSans: theme.palette.fontFamilies.sans,
    fontMono: theme.palette.fontFamilies.mono,
  };
}

/** Semantic Home Assistant state coloring calibrated to the active theme. */
export function resolveHaStateColor(
  state: string,
  domain: string,
  deviceClass: string | undefined,
  chartTheme: ResolvedChartTheme,
): string {
  const s = state.trim().toLowerCase();
  const dark = chartTheme.mode === 'dark';
  if (s === 'unavailable' || s === 'unknown' || s === '') return chartTheme.offline;

  if (s === 'heating' || s === 'heat' || s === 'preheating') return chartTheme.spectrum.orange;
  if (s === 'cooling' || s === 'cool') return chartTheme.spectrum.blue;
  if (s === 'drying' || s === 'dry') return chartTheme.spectrum.teal;
  if (s === 'humidifying') return chartTheme.spectrum.cyan;
  if (s === 'fan' || s === 'fan_only' || s === 'auto' || s === 'heat_cool') {
    return chartTheme.spectrum.green;
  }

  const hazardClasses = new Set([
    'smoke',
    'gas',
    'carbon_monoxide',
    'moisture',
    'problem',
    'safety',
    'tamper',
    'battery',
  ]);
  if (domain === 'binary_sensor' && deviceClass && hazardClasses.has(deviceClass)) {
    if (s === 'on' || s === 'detected' || s === 'wet' || s === 'problem' || s === 'unsafe') {
      return chartTheme.negative;
    }
    if (s === 'off' || s === 'clear' || s === 'dry' || s === 'ok' || s === 'safe') {
      return withChartAlpha(chartTheme.neutral, dark ? 0.26 : 0.22);
    }
  }

  if (
    s === 'on' ||
    s === 'open' ||
    s === 'opening' ||
    s === 'detected' ||
    s === 'home' ||
    s === 'playing' ||
    s === 'cleaning' ||
    s === 'above_horizon' ||
    s === 'connected' ||
    s === 'charging' ||
    s === 'unlocked'
  ) {
    if (domain === 'light') return chartTheme.spectrum.yellow;
    if (domain === 'lock' && s === 'unlocked') return chartTheme.warning;
    if (
      domain === 'binary_sensor' &&
      (deviceClass === 'door' || deviceClass === 'window' || deviceClass === 'garage_door')
    ) {
      return chartTheme.warning;
    }
    return chartTheme.palette[0] ?? chartTheme.accent;
  }

  if (s === 'locked' || s === 'armed_away' || s === 'armed_home' || s === 'armed_night') {
    return chartTheme.positive;
  }
  if (s === 'triggered' || s === 'jammed' || s === 'error') {
    return chartTheme.negative;
  }
  if (s === 'paused' || s === 'buffering' || s === 'pending' || s === 'returning') {
    return chartTheme.warning;
  }

  if (
    s === 'off' ||
    s === 'closed' ||
    s === 'closing' ||
    s === 'idle' ||
    s === 'standby' ||
    s === 'not_home' ||
    s === 'away' ||
    s === 'docked' ||
    s === 'below_horizon' ||
    s === 'disarmed' ||
    s === 'clear'
  ) {
    return withChartAlpha(chartTheme.neutral, dark ? 0.26 : 0.2);
  }

  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
  return chartTheme.palette[Math.abs(hash) % chartTheme.palette.length] ?? chartTheme.accent;
}

export function pickSeriesColor(
  explicit: ChartColorInput | undefined,
  index: number,
  chartTheme: ResolvedChartTheme,
  uiTheme: UiTheme,
): string {
  const fallback = chartTheme.palette[index % chartTheme.palette.length] ?? chartTheme.accent;
  return resolveChartColor(explicit, uiTheme, fallback);
}

export function resolveAreaGradientColors(
  stroke: string,
  fillOverride: string | undefined,
  fillOpacity: number,
  mode: 'dark' | 'light',
): { readonly top: string; readonly bottom: string } {
  const base = fillOverride ?? stroke;
  const topAlpha = Math.max(0.04, Math.min(0.65, fillOpacity));
  const bottomAlpha = mode === 'dark' ? 0.01 : 0.015;
  return {
    top: withChartAlpha(base, topAlpha),
    bottom: withChartAlpha(base, bottomAlpha),
  };
}

export { rgba, oklch };
