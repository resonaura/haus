/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { StatsDataPoint, StatisticMetadata } from '@haus/core';
import type {
  ChartColorInput,
  ChartCurveType,
  ChartDecimationConfig,
  ChartThemeOverrides,
} from './core/types.js';

export type TimeRangePreset = '1h' | '24h' | '7d' | '30d' | '1y' | 'custom';

export interface TimeRangeBounds {
  readonly from: number;
  readonly to: number;
  readonly preset: TimeRangePreset;
}

export interface ChartDimensions {
  readonly width: number;
  readonly height: number;
  readonly paddingTop?: number;
  readonly paddingRight?: number;
  readonly paddingBottom?: number;
  readonly paddingLeft?: number;
}

export interface TimeseriesChartProps {
  readonly id?: string;
  readonly data: readonly StatsDataPoint[];
  readonly seriesName?: string;
  readonly unit?: string;
  readonly height?: number;
  readonly strokeColor?: ChartColorInput;
  readonly fillColor?: ChartColorInput;
  readonly colors?: ChartThemeOverrides;
  readonly kind?: 'area' | 'line' | 'bar';
  readonly curve?: ChartCurveType;
  readonly smoothing?: number;
  readonly decimation?: ChartDecimationConfig;
  readonly showMinMaxBand?: boolean;
  readonly showGrid?: boolean;
  readonly isLive?: boolean;
  readonly onHoverPoint?: (point: StatsDataPoint | null) => void;
  readonly className?: string;
}

export interface StatGraphCardProps {
  readonly id?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly metadata?: StatisticMetadata;
  readonly data: readonly StatsDataPoint[];
  readonly currentVal?: number | null;
  readonly unit?: string;
  readonly strokeColor?: ChartColorInput;
  readonly colors?: ChartThemeOverrides;
  readonly curve?: ChartCurveType;
  readonly smoothing?: number;
  readonly kind?: 'area' | 'line' | 'bar';
  readonly variant?: 'plain' | 'glass';
  readonly selectedPreset?: TimeRangePreset;
  readonly onPresetChange?: (preset: TimeRangePreset) => void;
  readonly isLoading?: boolean;
  readonly className?: string;
}
