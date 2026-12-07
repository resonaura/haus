/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { useHausUi } from '../primitives/context.js';
import { Row, Stack } from '../primitives/elements.js';
import { SegmentedControl } from '../primitives/kit/segments.js';
import type { ChartCurveType, ChartThemeOverrides, ChartTooltipPayload } from './core/types.js';
import {
  buildHaHistoryChartSpec,
  buildHaStatisticsChartSpec,
  type HaEntityChartDescriptor,
  type HaHistorySample,
  type HaStatisticSample,
} from './ha/index.js';
import { HausChart } from './haus-chart.js';

export type HaChartStyleChoice = 'auto' | 'area' | 'line' | 'bar';
export type HaChartSmoothChoice = 'smooth' | 'linear' | 'step-after';

export interface HaDeviceChartProps {
  readonly id?: string;
  readonly entity: HaEntityChartDescriptor;
  readonly history?: readonly HaHistorySample[];
  readonly statistics?: readonly HaStatisticSample[];
  readonly metric?: 'mean' | 'min' | 'max' | 'sum' | 'state' | 'change';
  readonly from?: number;
  readonly to?: number;
  readonly height?: number;
  readonly colors?: ChartThemeOverrides;
  readonly curve?: ChartCurveType;
  readonly smoothing?: number;
  readonly showControls?: boolean;
  readonly emptyMessage?: string;
  readonly className?: string;
  readonly onHoverChange?: (tooltip: ChartTooltipPayload | null, index: number | null) => void;
}

/**
 * Home Assistant-aware device telemetry & state history chart.
 * Automatically picks the right visualization for any HA domain / device_class / state_class
 * (Climate combo with heating/cooling spans, State Timeline for binary/locks/doors/switches,
 * Energy/Water/Gas delta Bars, or smooth Area + Min/Max bands for measurements).
 */
export function HaDeviceChart({
  id,
  entity,
  history,
  statistics,
  metric,
  from,
  to,
  height,
  colors,
  curve,
  smoothing,
  showControls = false,
  emptyMessage,
  className,
  onHoverChange,
}: HaDeviceChartProps): React.ReactElement {
  const { theme } = useHausUi();
  const [styleChoice, setStyleChoice] = React.useState<HaChartStyleChoice>('auto');
  const [smoothChoice, setSmoothChoice] = React.useState<HaChartSmoothChoice>(
    curve === 'linear' ? 'linear' : curve === 'step-after' ? 'step-after' : 'smooth',
  );

  const effectiveCurve: ChartCurveType | undefined = showControls ? smoothChoice : curve;
  const effectiveSmoothing =
    smoothing ?? (effectiveCurve === 'linear' || effectiveCurve === 'step-after' ? 0 : 0.45);

  const spec = React.useMemo(() => {
    const baseOpts = {
      from,
      to,
      colors,
      metric,
      emptyMessage,
      kindOverride: showControls ? styleChoice : 'auto',
      curveOverride: effectiveCurve,
      smoothingOverride: effectiveSmoothing,
    } as const;

    if (statistics && statistics.length > 0) {
      return buildHaStatisticsChartSpec(entity, statistics, baseOpts);
    }
    return buildHaHistoryChartSpec(entity, history ?? [], theme, baseOpts);
  }, [
    entity,
    history,
    statistics,
    theme,
    from,
    to,
    colors,
    metric,
    emptyMessage,
    showControls,
    styleChoice,
    effectiveCurve,
    effectiveSmoothing,
  ]);

  const supportsStyleControls = showControls && spec.kind !== 'timeline';
  const supportsSmoothControls =
    supportsStyleControls &&
    (spec.kind === 'area' || spec.kind === 'line' || spec.kind === 'mixed');

  return (
    <Stack gapPx={10} className={className}>
      {supportsStyleControls && (
        <Row align="center" justify="between" gapPx={8} wrap>
          <SegmentedControl<HaChartStyleChoice>
            size="sm"
            aria-label="Chart style"
            value={styleChoice}
            items={[
              { value: 'auto', label: 'Auto' },
              { value: 'area', label: 'Area' },
              { value: 'line', label: 'Line' },
              { value: 'bar', label: 'Bar' },
            ]}
            onValueChange={setStyleChoice}
          />
          {supportsSmoothControls && (
            <SegmentedControl<HaChartSmoothChoice>
              size="sm"
              aria-label="Curve smoothing"
              value={smoothChoice}
              items={[
                { value: 'smooth', label: 'Smooth' },
                { value: 'linear', label: 'Linear' },
                { value: 'step-after', label: 'Step' },
              ]}
              onValueChange={setSmoothChoice}
            />
          )}
        </Row>
      )}
      <HausChart id={id} {...spec} height={height} onHoverChange={onHoverChange} />
    </Stack>
  );
}
