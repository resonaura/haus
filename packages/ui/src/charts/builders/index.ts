/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { UiTheme } from '../../ir/node.js';
import { resolveChartTheme } from '../core/palette.js';
import type { ChartScene } from '../core/scene.js';
import type { HausChartSpec } from '../core/types.js';
import { buildBarScene } from './bar.js';
import { buildBoxPlotScene } from './boxplot.js';
import { buildCartesianScene } from './cartesian.js';
import { buildCircularScene, buildRadialScene } from './circular.js';
import { buildHistogramScene } from './histogram.js';
import { buildRadarScene } from './radar.js';
import { buildScatterOrBubbleScene } from './scatter.js';
import { buildTimelineScene } from './timeline.js';
import { buildTreemapScene } from './treemap.js';
import { buildWaterfallScene } from './waterfall.js';

export interface BuildChartSceneOptions {
  readonly width: number;
  readonly height: number;
  readonly theme: UiTheme;
  readonly hiddenIds?: ReadonlySet<string>;
  readonly activeIndex?: number | null;
}

const EMPTY_HIDDEN: ReadonlySet<string> = new Set();

/**
 * Pure deterministic chart scene compiler: takes any `HausChartSpec` + active `UiTheme`
 * and produces a renderer-neutral `ChartScene` consumable by Canvas2D (GPUIX Skia / DOM)
 * and SVG (`VectorGraphic` / React Native).
 */
export function buildChartScene(spec: HausChartSpec, opts: BuildChartSceneOptions): ChartScene {
  const width = Math.max(40, Math.round(opts.width));
  const height = Math.max(24, Math.round(opts.height));
  const chartTheme = resolveChartTheme(opts.theme, spec.colors);
  const hidden = opts.hiddenIds ?? EMPTY_HIDDEN;
  const active = opts.activeIndex ?? null;

  switch (spec.kind) {
    case 'line':
    case 'area':
    case 'mixed':
    case 'sparkline':
      return buildCartesianScene(
        spec.kind,
        spec.series,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        hidden,
        active,
      );
    case 'bar':
      return buildBarScene(spec.bar, spec, chartTheme, opts.theme, width, height, hidden, active);
    case 'histogram':
      return buildHistogramScene(
        spec.histogram,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        active,
      );
    case 'pie':
    case 'donut':
      return buildCircularScene(
        spec.kind,
        spec.circular,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        hidden,
        active,
      );
    case 'scatter':
    case 'bubble':
      return buildScatterOrBubbleScene(
        spec.kind,
        spec.scatter,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        hidden,
        active,
      );
    case 'radar':
      return buildRadarScene(
        spec.radar,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        hidden,
        active,
      );
    case 'boxplot':
      return buildBoxPlotScene(spec.boxplot, spec, chartTheme, opts.theme, width, height, active);
    case 'waterfall':
      return buildWaterfallScene(
        spec.waterfall,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        active,
      );
    case 'treemap':
      return buildTreemapScene(spec.treemap, spec, chartTheme, opts.theme, width, height, active);
    case 'timeline':
      return buildTimelineScene(spec.timeline, spec, chartTheme, opts.theme, width, height, active);
    case 'radial':
      return buildRadialScene(
        spec.radial,
        spec,
        chartTheme,
        opts.theme,
        width,
        height,
        hidden,
        active,
      );
  }
}
