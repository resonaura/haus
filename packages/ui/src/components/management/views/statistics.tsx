/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useState } from 'react';
import { isRecord } from '@haus/core/record';
import { HaDeviceChart, formatChartNumber, type HaStatisticSample } from '../../../charts/index.js';
import { colorToken, insets, px, SolidMaterial } from '../../../ir/index.js';
import {
  Card,
  Divider,
  HausButton,
  HausSegmentedControl,
  Heading,
  Row,
  ScrollView,
  Stack,
  Text,
  TextInput,
} from '../../../primitives/index.js';
import { UiIcon } from '../../icon.js';

const ranges = [
  { value: 'day', label: '24 hours', days: 1, period: 'hour' },
  { value: 'week', label: '7 days', days: 7, period: 'hour' },
  { value: 'month', label: '30 days', days: 30, period: 'day' },
  { value: 'year', label: '12 months', days: 365, period: 'month' },
] as const;

type MetricKey = 'mean' | 'min' | 'max' | 'sum' | 'state';

const metricLabels: Readonly<Record<MetricKey, string>> = {
  mean: 'Mean',
  min: 'Min',
  max: 'Max',
  sum: 'Total',
  state: 'Value',
};

interface Statistic {
  readonly id: string;
  readonly label: string;
  readonly unit?: string;
  readonly hasMean: boolean;
  readonly hasSum: boolean;
  readonly defaultMetric: MetricKey;
}

export type StatisticsRequest = (message: Record<string, unknown>) => Promise<unknown>;

function asFinite(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function statistics(payload: unknown): Statistic[] {
  if (!Array.isArray(payload)) return [];
  return payload
    .flatMap((item): Statistic[] => {
      if (!isRecord(item) || typeof item.statistic_id !== 'string') return [];
      const hasMean =
        item.has_mean === true || (typeof item.mean_type === 'number' && item.mean_type !== 0);
      const hasSum = item.has_sum === true;
      return [
        {
          id: item.statistic_id,
          label: typeof item.name === 'string' && item.name ? item.name : item.statistic_id,
          unit: typeof item.unit_of_measurement === 'string' ? item.unit_of_measurement : undefined,
          hasMean,
          hasSum,
          defaultMetric: hasMean ? 'mean' : hasSum ? 'sum' : 'state',
        },
      ];
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

function parseSamples(payload: unknown, sensor: Statistic): HaStatisticSample[] {
  const rows = isRecord(payload) ? payload[sensor.id] : undefined;
  if (!Array.isArray(rows)) return [];
  return rows.slice(-2000).flatMap((row): HaStatisticSample[] => {
    if (!isRecord(row) || typeof row.start !== 'number' || !Number.isFinite(row.start)) return [];
    const mean = asFinite(row.mean);
    const min = asFinite(row.min);
    const max = asFinite(row.max);
    const sum = asFinite(row.sum);
    const state = asFinite(row.state);
    const change = asFinite(row.change);
    if (
      mean === null &&
      min === null &&
      max === null &&
      sum === null &&
      state === null &&
      change === null
    ) {
      return [];
    }
    return [{ start: row.start, mean, min, max, sum, state, change }];
  });
}

export function StatisticsWorkspaceView({ request }: { readonly request?: StatisticsRequest }) {
  const [available, setAvailable] = useState<Statistic[]>([]);
  const [selected, setSelected] = useState<Statistic>();
  const [samples, setSamples] = useState<HaStatisticSample[]>([]);
  const [range, setRange] = useState<(typeof ranges)[number]['value']>('week');
  const [metric, setMetric] = useState<MetricKey>('mean');
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(Boolean(request));
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!request) return;
    let active = true;
    setLoading(true);
    setError('');
    void request({ type: 'recorder/list_statistic_ids' })
      .then(
        (result) => {
          if (!active) return;
          const list = statistics(result);
          setAvailable(list);
          setSelected((previous) => list.find((item) => item.id === previous?.id) ?? list[0]);
        },
        () => {
          if (active) setError('Could not load recorded sensors.');
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request, refresh]);

  useEffect(() => {
    if (selected) setMetric(selected.defaultMetric);
  }, [selected]);

  useEffect(() => {
    if (!request || !selected) return;
    let active = true;
    const period = ranges.find((option) => option.value === range) ?? ranges[1];
    setSamples([]);
    setLoading(true);
    setError('');
    void request({
      type: 'recorder/statistics_during_period',
      start_time: new Date(Date.now() - period.days * 86_400_000).toISOString(),
      statistic_ids: [selected.id],
      period: period.period,
      types: ['change', 'max', 'mean', 'min', 'state', 'sum'],
    })
      .then(
        (result) => {
          if (active) setSamples(parseSamples(result, selected));
        },
        () => {
          if (active) setError('Could not load recorded values.');
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [request, selected, range]);

  const metricOptions = useMemo(() => {
    if (!selected) return [] as MetricKey[];
    const opts: MetricKey[] = [];
    if (selected.hasMean) opts.push('mean', 'min', 'max');
    if (selected.hasSum) opts.push('sum');
    if (samples.some((s) => s.state !== null && s.state !== undefined)) opts.push('state');
    const availableOpts = opts.filter((key) =>
      samples.some((s) => s[key] !== null && s[key] !== undefined),
    );
    return availableOpts.length > 0 ? availableOpts : [selected.defaultMetric];
  }, [selected, samples]);

  const effectiveMetric = metricOptions.includes(metric)
    ? metric
    : (metricOptions[0] ?? selected?.defaultMetric ?? 'mean');

  const values = useMemo(
    () =>
      samples
        .map((s) => s[effectiveMetric] ?? s.mean ?? s.state ?? s.sum ?? null)
        .filter((v): v is number => v !== null && Number.isFinite(v)),
    [samples, effectiveMetric],
  );

  if (!request) {
    return (
      <Stack gapPx={7}>
        <UiIcon name="activity" size={22} />
        <Heading level={2}>Recorded sensor history</Heading>
        <Text tone="muted">Connect your Haus Hub to browse recorded sensor statistics.</Text>
      </Stack>
    );
  }

  const filtered = available.filter((item) =>
    `${item.label} ${item.id}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const latest = values.at(-1);
  const low = values.length > 0 ? Math.min(...values) : undefined;
  const high = values.length > 0 ? Math.max(...values) : undefined;
  const avg = values.length > 0 ? values.reduce((sum, v) => sum + v, 0) / values.length : undefined;

  return (
    <Stack gapPx={15}>
      <Row gapPx={18} wrap align="center">
        <Text size={12} tone="muted" style={{ typography: { tabularNums: true } }}>
          {`${available.length} tracked statistics`}
        </Text>
        <Text size={12} tone="muted" style={{ typography: { tabularNums: true } }}>
          {`${samples.length} points in this view`}
        </Text>
        {latest !== undefined && (
          <Text size={12.5} weight={600} style={{ typography: { tabularNums: true } }}>
            {`${latest}${selected?.unit ? ` ${selected.unit}` : ''}`}
          </Text>
        )}
      </Row>
      <Row align="start" gapPx={15} wrap>
        <ScrollView
          orientation="vertical"
          style={{
            layout: { width: px(204), maxHeight: px(460), direction: 'column', gap: px(8) },
          }}
        >
          <Text size={13} weight={600}>
            Recorded sensors
          </Text>
          <TextInput
            id="statistic-search"
            ariaLabel="Find a statistic"
            value={filter}
            placeholder="Find a statistic"
            onChange={setFilter}
            style={{
              layout: { padding: insets(6, 9), minHeight: px(35) },
              material: new SolidMaterial(colorToken('soft')),
            }}
          />
          {filtered.map((item) => (
            <HausButton
              key={item.id}
              size="sm"
              variant={selected?.id === item.id ? 'filled' : 'plain'}
              onPress={() => setSelected(item)}
            >
              <Text size={12} style={{ typography: { maxLines: 1, truncate: true } }}>
                {item.label}
              </Text>
            </HausButton>
          ))}
        </ScrollView>

        <Card
          paddingPx={18}
          radiusPx={24}
          style={{ layout: { flexGrow: 1, minWidth: px(280), gap: px(14) } }}
        >
          <Row align="center" justify="between" gapPx={12} wrap>
            <Stack gapPx={2}>
              <Heading level={2} size={17}>
                {selected?.label ?? 'Statistics'}
              </Heading>
              {selected && (
                <Text size={11} tone="muted" mono>
                  {selected.id}
                </Text>
              )}
            </Stack>
            <HausSegmentedControl
              id="statistic-range"
              aria-label="History range"
              value={range}
              options={ranges}
              onChange={setRange}
            />
          </Row>

          {metricOptions.length > 1 && (
            <HausSegmentedControl<MetricKey>
              id="statistic-metric"
              aria-label="Statistic metric"
              value={effectiveMetric}
              options={metricOptions.map((key) => ({ value: key, label: metricLabels[key] }))}
              onChange={setMetric}
            />
          )}

          {error ? (
            <Row gapPx={8} align="center">
              <Text tone="critical" role="alert">
                {error}
              </Text>
              <HausButton onPress={() => setRefresh((v) => v + 1)}>Retry</HausButton>
            </Row>
          ) : loading ? (
            <Text tone="muted" role="status">
              Loading recorded values…
            </Text>
          ) : samples.length > 0 && selected ? (
            <>
              <HaDeviceChart
                id="recorder-trend"
                entity={{
                  entityId: selected.id,
                  name: selected.label,
                  unit: selected.unit,
                  hasMean: selected.hasMean,
                  hasSum: selected.hasSum,
                }}
                statistics={samples}
                metric={effectiveMetric}
                height={224}
                showControls
              />
              {low !== undefined && avg !== undefined && high !== undefined && (
                <>
                  <Divider />
                  <Row justify="between" gapPx={12} wrap>
                    <Stack gapPx={1}>
                      <Text size={10.5} tone="muted">
                        Low
                      </Text>
                      <Text size={12.5} weight={600} style={{ typography: { tabularNums: true } }}>
                        {formatChartNumber(low, { unit: selected.unit })}
                      </Text>
                    </Stack>
                    <Stack gapPx={1}>
                      <Text size={10.5} tone="muted">
                        Average
                      </Text>
                      <Text size={12.5} weight={600} style={{ typography: { tabularNums: true } }}>
                        {formatChartNumber(avg, { unit: selected.unit })}
                      </Text>
                    </Stack>
                    <Stack gapPx={1}>
                      <Text size={10.5} tone="muted">
                        High
                      </Text>
                      <Text size={12.5} weight={600} style={{ typography: { tabularNums: true } }}>
                        {formatChartNumber(high, { unit: selected.unit })}
                      </Text>
                    </Stack>
                  </Row>
                </>
              )}
            </>
          ) : (
            <Text tone="muted">No recorded values for this period.</Text>
          )}
          <Text tone="muted" size={10.5}>
            Recorded locally by your home
          </Text>
        </Card>
      </Row>
    </Stack>
  );
}
