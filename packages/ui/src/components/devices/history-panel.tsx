/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { pct, px } from '@kgx/ir';
import { formatChartNumber } from '@kgx/charts';
import { HaDeviceChart, type HaHistorySample } from '../../charts/index.js';
import { Box, KgxSegmentedControl, Row, Select, Stack, Text } from '@kgx/ui';
import type { TrendPoint } from '../trend.js';

export interface HistoryEntityOption {
  readonly id: string;
  readonly label: string;
  readonly unit?: string;
  readonly domain?: string;
  readonly deviceClass?: string;
  readonly stateClass?: string;
  readonly precision?: number;
}

export function DeviceHistoryPanel({
  entities,
  selectedEntityId,
  days,
  loading,
  error,
  points,
  rawPoints,
  from,
  to,
  rememberedUntil,
  onSelectEntity,
  onSelectDays,
}: {
  readonly entities: readonly HistoryEntityOption[];
  readonly selectedEntityId: string;
  readonly days: 1 | 7;
  readonly loading: boolean;
  readonly error: string;
  readonly points: readonly TrendPoint[];
  readonly rawPoints?: readonly HaHistorySample[];
  readonly from?: number;
  readonly to?: number;
  /** The hub is away, and this device knows the history only until then. */
  readonly rememberedUntil?: number;
  readonly onSelectEntity: (id: string) => void;
  readonly onSelectDays: (days: 1 | 7) => void;
}) {
  if (entities.length === 0) {
    return (
      <Text tone="muted" size={12}>
        No historical telemetry is available for this device.
      </Text>
    );
  }

  const active = entities.find((item) => item.id === selectedEntityId);
  const unit = active?.unit ?? '';
  const precision = active?.precision ?? 1;
  const historySamples: readonly HaHistorySample[] =
    rawPoints && rawPoints.length > 0
      ? rawPoints
      : points.map((p) => ({ at: p.time, state: String(p.value) }));

  const numericValues = historySamples
    .map((sample) => {
      const n = Number(sample.state);
      return sample.state.trim() && Number.isFinite(n) ? n : null;
    })
    .filter((v): v is number => v !== null);
  const latest = numericValues.at(-1);
  const minVal = numericValues.length ? Math.min(...numericValues) : undefined;
  const maxVal = numericValues.length ? Math.max(...numericValues) : undefined;
  const avgVal = numericValues.length
    ? numericValues.reduce((sum, v) => sum + v, 0) / numericValues.length
    : undefined;

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <Row gapPx={8} align="center" justify="between" wrap>
        <Box style={{ layout: { flexGrow: 1, minWidth: px(160) } }}>
          <Select
            id="device-history-entity"
            aria-label="History measurement"
            value={selectedEntityId}
            items={entities.map((e) => ({ value: e.id, label: e.label }))}
            onChange={onSelectEntity}
          />
        </Box>
        <KgxSegmentedControl<'1' | '7'>
          id="device-history-period"
          aria-label="History period"
          value={String(days) as '1' | '7'}
          options={[
            { value: '1', label: '24 hours' },
            { value: '7', label: '7 days' },
          ]}
          onChange={(next) => onSelectDays(next === '7' ? 7 : 1)}
        />
      </Row>

      {loading ? (
        <Text tone="muted" size={12}>
          Loading measurement history…
        </Text>
      ) : error ? (
        <Text tone="critical" size={12}>
          {error}
        </Text>
      ) : historySamples.length > 0 ? (
        <Stack gapPx={10}>
          {rememberedUntil !== undefined && (
            <Text size={12} tone="secondary" role="status">
              {`Until ${new Date(rememberedUntil).toLocaleString()}. The hub cannot be reached, so what came later is missing.`}
            </Text>
          )}
          <HaDeviceChart
            id="device-history-chart"
            entity={{
              entityId: active?.id ?? selectedEntityId,
              domain: active?.domain,
              name: active?.label,
              deviceClass: active?.deviceClass,
              stateClass: active?.stateClass,
              unit: active?.unit,
              precision: active?.precision,
            }}
            history={historySamples}
            from={from}
            to={to}
            height={196}
            showControls
          />
          {numericValues.length > 0 && (
            <Row justify="between" style={{ layout: { width: pct(100) } }}>
              <Text size={11} tone="muted" style={{ typography: { tabularNums: true } }}>
                Low: {formatChartNumber(minVal!, { precision, unit })}
              </Text>
              <Text size={11} tone="muted" style={{ typography: { tabularNums: true } }}>
                Avg: {formatChartNumber(avgVal!, { precision, unit })}
              </Text>
              <Text size={11} weight={600} style={{ typography: { tabularNums: true } }}>
                Latest: {formatChartNumber(latest!, { precision, unit })}
              </Text>
              <Text size={11} tone="muted" style={{ typography: { tabularNums: true } }}>
                High: {formatChartNumber(maxVal!, { precision, unit })}
              </Text>
            </Row>
          )}
        </Stack>
      ) : (
        <Text tone="muted" size={12}>
          No history recorded in this range.
        </Text>
      )}
    </Stack>
  );
}
