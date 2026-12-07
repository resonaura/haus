/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import type { ChartTooltipPayload, HausChartSpec } from './core/types.js';
import { ChartSurface } from './render/surface.js';

export type HausChartProps = HausChartSpec & {
  readonly id?: string;
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
  readonly onHoverChange?: (tooltip: ChartTooltipPayload | null, index: number | null) => void;
};

/**
 * Flagship cross-platform chart component for `@haus/ui` (GPUIX Skia Canvas 2D,
 * Electron/Web HTML5 Canvas 2D, and React Native SVG).
 *
 * Supports Line, Area, Bar (vertical/horizontal/stacked), Histogram, Pie, Donut,
 * Scatter, Bubble, Radar, BoxPlot, Waterfall, Treemap, HA State Timeline, Radial/Gauge,
 * Mixed combos, and Sparklines — with theme-reactive palettes, full color overrides,
 * configurable smoothing, automatic key-point decimation, and Liquid Glass hover overlays.
 */
export function HausChart({
  id,
  width,
  height,
  className,
  onHoverChange,
  ...spec
}: HausChartProps): React.ReactElement {
  const defaultHeight =
    spec.kind === 'sparkline'
      ? 42
      : spec.kind === 'timeline'
        ? Math.max(76, spec.timeline.rows.length * 42 + 34)
        : 220;

  return (
    <ChartSurface
      id={id}
      spec={spec as HausChartSpec}
      width={width}
      height={height ?? defaultHeight}
      className={className}
      onHoverChange={onHoverChange}
    />
  );
}
