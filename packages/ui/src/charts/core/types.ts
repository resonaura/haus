/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ColorValue, SemanticColorToken } from '../../ir/geometry.js';

export type ChartKind =
  | 'line'
  | 'area'
  | 'bar'
  | 'histogram'
  | 'pie'
  | 'donut'
  | 'scatter'
  | 'bubble'
  | 'radar'
  | 'boxplot'
  | 'waterfall'
  | 'treemap'
  | 'timeline'
  | 'radial'
  | 'mixed'
  | 'sparkline';

export type ChartCurveType =
  'smooth' | 'catmull-rom' | 'linear' | 'step-after' | 'step-before' | 'step-center';

export type ChartDecimationMode = 'smart' | 'lttb' | 'minmax' | 'peak-valley' | 'none';

export type ChartPalettePreset =
  'theme' | 'apple' | 'monochrome' | 'vivid' | 'thermal' | 'ocean' | 'earth';

/** Accepts a semantic theme token, structured `ColorValue`, or CSS color string (`#hex`, `rgb`, `oklch`, `hsl`). */
export type ChartColorInput = SemanticColorToken | ColorValue | string;

export interface ChartThresholdStop {
  readonly value: number;
  readonly color: ChartColorInput;
  readonly label?: string;
}

export interface ChartSmoothingConfig {
  /** Curve interpolation style (default: `'smooth'` monotone cubic). */
  readonly curve?: ChartCurveType;
  /** Curve tension / smoothness factor in `[0, 1]` (`0` = linear, `0.45` = Apple Health smooth, `1` = max). */
  readonly tension?: number;
  /** Optional signal pre-smoothing `[0, 1]` for noisy sensor readings (0 = exact raw values). */
  readonly valueSmoothing?: number;
}

export interface ChartDecimationConfig {
  /** Key-point reduction algorithm when dense datasets exceed pixel budget (default: `'smart'`). */
  readonly mode?: ChartDecimationMode;
  /** Maximum plotted points per series; defaults adaptively to chart width (~1 point per 4–6 px). */
  readonly maxPoints?: number;
  /** Highlight key extrema points (global high, low, prominent peaks/troughs) with subtle markers. */
  readonly highlightKeyPoints?: boolean;
  /** Maximum prominent key-point markers per series (default: 5). */
  readonly maxKeyMarkers?: number;
}

export interface ChartAxisConfig {
  readonly show?: boolean;
  readonly label?: string;
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  readonly tickCount?: number;
  readonly precision?: number;
  readonly grid?: boolean;
  readonly format?: (value: number) => string;
}

export interface ChartTimeAxisConfig extends ChartAxisConfig {
  readonly kind?: 'time' | 'numeric' | 'category';
  readonly formatTimestamp?: (ms: number, spanMs: number) => string;
}

export interface ChartAnnotation {
  readonly id?: string;
  readonly axis: 'x' | 'y';
  readonly value: number;
  readonly valueEnd?: number;
  readonly label?: string;
  readonly color?: ChartColorInput;
  readonly dashed?: boolean;
  readonly fillOpacity?: number;
}

export interface ChartSpanOverlay {
  readonly from: number;
  readonly to: number;
  readonly label: string;
  readonly color: ChartColorInput;
  readonly opacity?: number;
}

export interface ChartSeriesPoint {
  readonly x: number;
  readonly y: number | null;
  readonly min?: number;
  readonly max?: number;
  readonly label?: string;
  readonly meta?: string;
  readonly rawState?: string;
}

export interface ChartCartesianSeries {
  readonly id: string;
  readonly name: string;
  readonly data: readonly ChartSeriesPoint[];
  /** Used in `'mixed'` charts (default follows top-level chart kind). */
  readonly type?: 'line' | 'area' | 'bar' | 'scatter';
  readonly unit?: string;
  readonly color?: ChartColorInput;
  readonly fillColor?: ChartColorInput;
  readonly fillOpacity?: number;
  readonly strokeWidth?: number;
  readonly dashed?: boolean;
  readonly curve?: ChartCurveType;
  readonly smoothing?: number;
  readonly showPoints?: boolean;
  readonly showMinMaxBand?: boolean;
  readonly bandOpacity?: number;
  readonly yAxis?: 'left' | 'right';
  readonly stacked?: boolean;
  readonly isLive?: boolean;
  readonly thresholds?: readonly ChartThresholdStop[];
}

export interface ChartBarSeries {
  readonly id: string;
  readonly name: string;
  readonly values: readonly (number | null)[];
  readonly unit?: string;
  readonly color?: ChartColorInput;
  readonly radiusPx?: number;
}

export interface ChartBarData {
  readonly categories: readonly string[];
  readonly series: readonly ChartBarSeries[];
  readonly orientation?: 'vertical' | 'horizontal';
  readonly stacked?: boolean;
  readonly barRadiusPx?: number;
  readonly showValues?: boolean;
}

export interface ChartHistogramData {
  /** Raw numeric samples to auto-bin, OR provide explicit `bins`. */
  readonly values?: readonly number[];
  readonly bins?: readonly {
    readonly start: number;
    readonly end: number;
    readonly count: number;
    readonly label?: string;
  }[];
  readonly binCount?: number;
  readonly color?: ChartColorInput;
  readonly showDensityCurve?: boolean;
  readonly unit?: string;
  readonly seriesName?: string;
}

export interface ChartSliceItem {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly color?: ChartColorInput;
  readonly detail?: string;
}

export interface ChartCircularData {
  readonly items: readonly ChartSliceItem[];
  readonly unit?: string;
  readonly innerRadiusRatio?: number;
  readonly padAngleDeg?: number;
  readonly centerLabel?: string;
  readonly centerValue?: string;
  readonly showSliceLabels?: boolean;
}

export interface ChartScatterPoint {
  readonly x: number;
  readonly y: number;
  readonly z?: number;
  readonly label?: string;
  readonly color?: ChartColorInput;
}

export interface ChartScatterSeries {
  readonly id: string;
  readonly name: string;
  readonly points: readonly ChartScatterPoint[];
  readonly color?: ChartColorInput;
  readonly showTrendline?: boolean;
  readonly pointRadius?: number;
}

export interface ChartRadarSeries {
  readonly id: string;
  readonly name: string;
  readonly values: readonly number[];
  readonly color?: ChartColorInput;
  readonly fillOpacity?: number;
}

export interface ChartRadarData {
  readonly axes: readonly string[];
  readonly series: readonly ChartRadarSeries[];
  readonly max?: number;
  readonly rings?: number;
  readonly unit?: string;
}

export interface ChartBoxPlotItem {
  readonly id: string;
  readonly label: string;
  /** Raw observations (quartiles & whiskers auto-computed) OR provide explicit stats. */
  readonly values?: readonly number[];
  readonly min?: number;
  readonly q1?: number;
  readonly median?: number;
  readonly q3?: number;
  readonly max?: number;
  readonly mean?: number;
  readonly outliers?: readonly number[];
  readonly color?: ChartColorInput;
}

export interface ChartWaterfallItem {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly kind?: 'delta' | 'total' | 'subtotal';
  readonly color?: ChartColorInput;
  readonly detail?: string;
}

export interface ChartTreemapItem {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly group?: string;
  readonly color?: ChartColorInput;
  readonly detail?: string;
}

export interface ChartTimelineSegment {
  readonly start: number;
  readonly end: number;
  readonly state: string;
  readonly label?: string;
  readonly color?: ChartColorInput;
  readonly unavailable?: boolean;
  readonly detail?: string;
}

export interface ChartTimelineRow {
  readonly id: string;
  readonly label: string;
  readonly segments: readonly ChartTimelineSegment[];
}

export interface ChartTimelineData {
  readonly rows: readonly ChartTimelineRow[];
  readonly from?: number;
  readonly to?: number;
  readonly rowHeight?: number;
  readonly showStateLabels?: boolean;
}

export interface ChartRadialRing {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly unit?: string;
  readonly color?: ChartColorInput;
  readonly thresholds?: readonly ChartThresholdStop[];
}

export interface ChartRadialData {
  readonly rings: readonly ChartRadialRing[];
  /** `'arc'` = semicircular/270° gauge, `'full'` = Apple Activity concentric rings. */
  readonly layout?: 'arc' | 'full';
  readonly startAngleDeg?: number;
  readonly endAngleDeg?: number;
  readonly centerLabel?: string;
  readonly centerValue?: string;
}

export interface ChartTooltipRow {
  readonly label: string;
  readonly value: string;
  readonly color: string;
  readonly secondary?: string;
  readonly active?: boolean;
}

export interface ChartTooltipPayload {
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly crosshairX?: number;
  readonly crosshairY?: number;
  readonly highlightPoints?: readonly {
    readonly x: number;
    readonly y: number;
    readonly color: string;
    readonly radius?: number;
  }[];
  readonly rows: readonly ChartTooltipRow[];
  readonly footer?: string;
}

export interface ChartThemeOverrides {
  readonly palette?: ChartPalettePreset | readonly ChartColorInput[];
  readonly accent?: ChartColorInput;
  readonly gridColor?: ChartColorInput;
  readonly axisColor?: ChartColorInput;
  readonly labelColor?: ChartColorInput;
  readonly crosshairColor?: ChartColorInput;
  readonly backgroundColor?: ChartColorInput;
  readonly positiveColor?: ChartColorInput;
  readonly negativeColor?: ChartColorInput;
  readonly neutralColor?: ChartColorInput;
}

export interface ChartMotionConfig {
  /** Master switch for chart animations (default: `true`; disabled automatically under `reducedMotion`). */
  readonly enabled?: boolean;
  /** Play an Apple-Way reveal animation on initial mount (default: `true`). */
  readonly entrance?: boolean;
  /** Initial mount reveal duration in ms (default: `480`). */
  readonly entranceDurationMs?: number;
  /** Smooth data/theme/range transition duration in ms (default: `320`). */
  readonly updateDurationMs?: number;
  /** Smooth hover highlight / crosshair / wedge transition duration in ms (default: `125`). */
  readonly hoverDurationMs?: number;
}

export interface ChartBaseOptions {
  readonly unit?: string;
  readonly precision?: number;
  readonly smoothing?: ChartSmoothingConfig;
  readonly decimation?: ChartDecimationConfig;
  readonly motion?: ChartMotionConfig;
  readonly xAxis?: ChartTimeAxisConfig;
  readonly yAxis?: ChartAxisConfig;
  readonly rightYAxis?: ChartAxisConfig;
  readonly annotations?: readonly ChartAnnotation[];
  readonly spans?: readonly ChartSpanOverlay[];
  readonly colors?: ChartThemeOverrides;
  readonly showGrid?: boolean;
  readonly showLegend?: boolean;
  readonly interactive?: boolean;
  readonly emptyMessage?: string;
}

export type HausChartSpec =
  | (ChartBaseOptions & {
      readonly kind: 'line' | 'area' | 'mixed' | 'sparkline';
      readonly series: readonly ChartCartesianSeries[];
      readonly stacked?: boolean;
    })
  | (ChartBaseOptions & {
      readonly kind: 'bar';
      readonly bar: ChartBarData;
    })
  | (ChartBaseOptions & {
      readonly kind: 'histogram';
      readonly histogram: ChartHistogramData;
    })
  | (ChartBaseOptions & {
      readonly kind: 'pie' | 'donut';
      readonly circular: ChartCircularData;
    })
  | (ChartBaseOptions & {
      readonly kind: 'scatter' | 'bubble';
      readonly scatter: readonly ChartScatterSeries[];
      readonly zUnit?: string;
      readonly zLabel?: string;
    })
  | (ChartBaseOptions & {
      readonly kind: 'radar';
      readonly radar: ChartRadarData;
    })
  | (ChartBaseOptions & {
      readonly kind: 'boxplot';
      readonly boxplot: readonly ChartBoxPlotItem[];
    })
  | (ChartBaseOptions & {
      readonly kind: 'waterfall';
      readonly waterfall: readonly ChartWaterfallItem[];
    })
  | (ChartBaseOptions & {
      readonly kind: 'treemap';
      readonly treemap: readonly ChartTreemapItem[];
    })
  | (ChartBaseOptions & {
      readonly kind: 'timeline';
      readonly timeline: ChartTimelineData;
    })
  | (ChartBaseOptions & {
      readonly kind: 'radial';
      readonly radial: ChartRadialData;
    });
