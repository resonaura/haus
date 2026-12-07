/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState } from 'react';
import { pct, px } from '../../ir/geometry.js';
import {
  ChartCard,
  HaDeviceChart,
  HausChart,
  type ChartCurveType,
  type ChartPalettePreset,
  type HaHistorySample,
} from '../../charts/index.js';
import {
  Grid,
  Heading,
  Row,
  SegmentedControl,
  Slider,
  Stack,
  Text,
} from '../../primitives/index.js';

const NOW = Date.UTC(2026, 11, 6, 18, 0, 0);
const HOUR = 3_600_000;

function makeDenseTempSeries() {
  return Array.from({ length: 420 }, (_, i) => {
    const t = NOW - (419 - i) * 3 * 60_000;
    const base = 21.2 + Math.sin(i / 26) * 2.1 + Math.cos(i / 9) * 0.45;
    const spike = i === 180 ? 2.6 : i === 310 ? -2.2 : 0;
    const y = Number((base + spike).toFixed(2));
    return { x: t, y, min: Number((y - 0.6).toFixed(2)), max: Number((y + 0.7).toFixed(2)) };
  });
}

function makeClimateHistory(): HaHistorySample[] {
  return Array.from({ length: 28 }, (_, i) => {
    const at = NOW - (27 - i) * HOUR;
    const target = i >= 7 && i <= 22 ? 22 : 19.5;
    const cur = Number((20.4 + Math.sin(i * 0.35) * 1.6 + (i > 12 ? 0.6 : -0.4)).toFixed(1));
    return {
      at,
      state: 'heat',
      attributes: {
        current_temperature: cur,
        temperature: target,
        hvac_action: cur < target - 0.2 ? 'heating' : 'idle',
      },
    };
  });
}

export function StoryboardChartsShowcase() {
  const [palette, setPalette] = useState<ChartPalettePreset>('theme');
  const [curve, setCurve] = useState<ChartCurveType>('smooth');
  const [tension, setTension] = useState(0.5);

  const denseTemp = useMemo(() => makeDenseTempSeries(), []);
  const climateHistory = useMemo(() => makeClimateHistory(), []);
  const colors = useMemo(() => ({ palette }), [palette]);

  return (
    <Stack gapPx={16} style={{ layout: { width: pct(100) } }}>
      <Row align="center" justify="between" gapPx={12} wrap>
        <Stack gapPx={2}>
          <Heading level={3} size={18} weight={600}>
            Charts & Home Assistant Telemetry
          </Heading>
          <Text size={12} tone="muted">
            Theme-reactive Apple-Way charts across GPUIX, Electron, Web, and Mobile with Liquid
            Glass hover overlays.
          </Text>
        </Stack>

        <Row align="center" gapPx={10} wrap>
          <SegmentedControl<ChartPalettePreset>
            size="sm"
            aria-label="Chart palette"
            value={palette}
            items={[
              { value: 'theme', label: 'Theme' },
              { value: 'apple', label: 'Apple' },
              { value: 'thermal', label: 'Thermal' },
              { value: 'ocean', label: 'Ocean' },
              { value: 'monochrome', label: 'Mono' },
            ]}
            onValueChange={setPalette}
          />
          <SegmentedControl<ChartCurveType>
            size="sm"
            aria-label="Curve style"
            value={curve}
            items={[
              { value: 'smooth', label: 'Smooth' },
              { value: 'linear', label: 'Linear' },
              { value: 'step-after', label: 'Step' },
            ]}
            onValueChange={setCurve}
          />
        </Row>
      </Row>

      <Row align="center" gapPx={12} style={{ layout: { maxWidth: px(320) } }}>
        <Slider
          id="storyboard-chart-smoothing"
          label="Smoothing"
          valueLabel={`${Math.round(tension * 100)}%`}
          value={Math.round(tension * 100)}
          min={0}
          max={100}
          step={5}
          size="sm"
          onChange={(v) => setTension(v / 100)}
        />
      </Row>

      <Grid columns={2} gapPx={14}>
        <ChartCard
          id="storyboard-chart-area"
          title="Living Room Temperature (420 pts → Key-Point Smart Decimation)"
          subtitle="Min/max confidence band + extrema preservation"
          value="22.1"
          unit="°C"
          delta={{ text: '+1.4°C', tone: 'positive' }}
          height={200}
          spec={{
            kind: 'area',
            unit: '°C',
            precision: 1,
            colors,
            smoothing: { curve, tension },
            decimation: { mode: 'smart', highlightKeyPoints: true, maxKeyMarkers: 5 },
            series: [
              {
                id: 'temp',
                name: 'Living Room',
                data: denseTemp,
                showMinMaxBand: true,
                isLive: true,
              },
            ],
            annotations: [{ axis: 'y', value: 23, label: 'Comfort high', color: 'warning' }],
          }}
        />

        <ChartCard
          id="storyboard-chart-climate"
          title="HA Climate · Thermostat Combo"
          subtitle="Current temp + stepped target + heating spans"
          value="21.6"
          unit="°C"
        >
          <HaDeviceChart
            id="storyboard-ha-climate"
            entity={{
              entityId: 'climate.living_room',
              domain: 'climate',
              name: 'Living Room Thermostat',
              unit: '°C',
            }}
            history={climateHistory}
            colors={colors}
            curve={curve}
            smoothing={tension}
            height={200}
          />
        </ChartCard>

        <ChartCard
          id="storyboard-chart-bar"
          title="HA Energy · Daily Grid & Solar"
          subtitle="Grouped & negative export bars"
          value="18.4"
          unit="kWh"
          height={200}
          spec={{
            kind: 'bar',
            unit: 'kWh',
            precision: 1,
            colors,
            bar: {
              categories: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
              series: [
                {
                  id: 'grid',
                  name: 'Grid import',
                  values: [12.4, 10.2, 14.1, 9.8, 11.5, 16.2, 13.8],
                },
                {
                  id: 'solar',
                  name: 'Solar export',
                  values: [-4.2, -6.8, -3.1, -7.4, -5.9, -6.2, -5.0],
                },
              ],
            },
          }}
        />

        <ChartCard
          id="storyboard-chart-timeline"
          title="HA State Timeline · Security & Presence"
          subtitle="Discrete state transitions & unavailable intervals"
          height={186}
          spec={{
            kind: 'timeline',
            colors,
            timeline: {
              from: NOW - 12 * HOUR,
              to: NOW,
              rows: [
                {
                  id: 'door',
                  label: 'Front Door',
                  segments: [
                    {
                      start: NOW - 12 * HOUR,
                      end: NOW - 9 * HOUR,
                      state: 'off',
                      label: 'Closed',
                      color: 'rgba(142,142,147,0.28)',
                    },
                    {
                      start: NOW - 9 * HOUR,
                      end: NOW - 8.4 * HOUR,
                      state: 'on',
                      label: 'Open',
                      color: 'warning',
                    },
                    {
                      start: NOW - 8.4 * HOUR,
                      end: NOW - 4 * HOUR,
                      state: 'off',
                      label: 'Closed',
                      color: 'rgba(142,142,147,0.28)',
                    },
                    {
                      start: NOW - 4 * HOUR,
                      end: NOW - 3.3 * HOUR,
                      state: 'unavailable',
                      label: 'Unavailable',
                      unavailable: true,
                    },
                    {
                      start: NOW - 3.3 * HOUR,
                      end: NOW,
                      state: 'off',
                      label: 'Closed',
                      color: 'rgba(142,142,147,0.28)',
                    },
                  ],
                },
                {
                  id: 'motion',
                  label: 'Hallway',
                  segments: [
                    {
                      start: NOW - 12 * HOUR,
                      end: NOW - 10 * HOUR,
                      state: 'off',
                      label: 'Clear',
                      color: 'rgba(142,142,147,0.28)',
                    },
                    {
                      start: NOW - 10 * HOUR,
                      end: NOW - 7 * HOUR,
                      state: 'on',
                      label: 'Detected',
                      color: 'info',
                    },
                    {
                      start: NOW - 7 * HOUR,
                      end: NOW - 2 * HOUR,
                      state: 'off',
                      label: 'Clear',
                      color: 'rgba(142,142,147,0.28)',
                    },
                    {
                      start: NOW - 2 * HOUR,
                      end: NOW,
                      state: 'on',
                      label: 'Detected',
                      color: 'info',
                    },
                  ],
                },
              ],
            },
          }}
        />

        <ChartCard
          id="storyboard-chart-donut"
          title="Power Distribution (Donut)"
          height={200}
          spec={{
            kind: 'donut',
            unit: 'W',
            colors,
            circular: {
              unit: 'W',
              centerLabel: 'Active Load',
              showSliceLabels: true,
              items: [
                { id: 'hvac', label: 'HVAC', value: 840 },
                { id: 'servers', label: 'Home Lab', value: 310 },
                { id: 'kitchen', label: 'Kitchen', value: 420 },
                { id: 'lighting', label: 'Lighting', value: 190 },
              ],
            },
          }}
        />

        <ChartCard
          id="storyboard-chart-radial"
          title="Room Air & Comfort Rings (Radial)"
          height={200}
          spec={{
            kind: 'radial',
            colors,
            radial: {
              layout: 'full',
              centerLabel: 'Comfort',
              centerValue: '92%',
              rings: [
                { id: 'air', label: 'Air Quality', value: 92, max: 100, unit: '%' },
                { id: 'humidity', label: 'Humidity', value: 54, max: 100, unit: '%' },
                { id: 'battery', label: 'Sensors', value: 86, max: 100, unit: '%' },
              ],
            },
          }}
        />

        <ChartCard
          id="storyboard-chart-histogram"
          title="Latency Distribution (Histogram + KDE)"
          height={200}
          spec={{
            kind: 'histogram',
            unit: 'ms',
            colors,
            histogram: {
              unit: 'ms',
              showDensityCurve: true,
              values: [
                12, 14, 15, 16, 17, 18, 18, 19, 20, 21, 21, 22, 22, 23, 24, 24, 25, 25, 26, 28, 29,
                31, 33, 36, 42, 45, 19, 20, 21, 23, 24, 22, 20, 18, 17, 26, 27, 29,
              ],
            },
          }}
        />

        <ChartCard
          id="storyboard-chart-boxplot"
          title="Weekly Room Temps (Box Plot)"
          height={200}
          spec={{
            kind: 'boxplot',
            unit: '°C',
            precision: 1,
            colors,
            boxplot: [
              {
                id: 'living',
                label: 'Living',
                values: [19.4, 20.1, 20.8, 21.3, 21.6, 22.0, 22.4, 24.8],
              },
              {
                id: 'bedroom',
                label: 'Bedroom',
                values: [17.8, 18.2, 18.7, 19.0, 19.5, 19.8, 20.4],
              },
              { id: 'office', label: 'Office', values: [20.0, 21.1, 21.8, 22.5, 23.0, 23.4, 24.1] },
              {
                id: 'kitchen',
                label: 'Kitchen',
                values: [19.8, 20.6, 21.4, 22.1, 22.8, 23.9, 25.5],
              },
            ],
          }}
        />

        <ChartCard
          id="storyboard-chart-radar"
          title="Room Comfort Profile (Radar)"
          height={210}
          spec={{
            kind: 'radar',
            unit: '%',
            colors,
            radar: {
              axes: ['Temp', 'Humidity', 'CO₂', 'Light', 'Quiet', 'Air'],
              max: 100,
              series: [
                { id: 'living', name: 'Living Room', values: [88, 76, 91, 82, 74, 94] },
                { id: 'office', name: 'Office', values: [78, 68, 72, 95, 86, 80] },
              ],
            },
          }}
        />

        <ChartCard
          id="storyboard-chart-waterfall"
          title="Daily Energy Balance (Waterfall)"
          height={200}
          spec={{
            kind: 'waterfall',
            unit: 'kWh',
            precision: 1,
            colors,
            waterfall: [
              { id: 'solar', label: 'Solar', value: 18.5 },
              { id: 'battery', label: 'Battery', value: 6.2 },
              { id: 'hvac', label: 'HVAC', value: -9.4 },
              { id: 'ev', label: 'EV', value: -8.1 },
              { id: 'home', label: 'Home', value: -4.2 },
              { id: 'net', label: 'Net', value: 3.0, kind: 'total' },
            ],
          }}
        />

        <ChartCard
          id="storyboard-chart-bubble"
          title="Device Efficiency (Bubble / Scatter)"
          height={200}
          spec={{
            kind: 'bubble',
            unit: 'W',
            zUnit: 'h/day',
            zLabel: 'Runtime',
            colors,
            xAxis: { label: 'Temp', unit: '°C' },
            yAxis: { label: 'Power', unit: 'W' },
            scatter: [
              {
                id: 'climate',
                name: 'Climate',
                points: [
                  { x: 18, y: 920, z: 6.5, label: 'Heat Pump' },
                  { x: 21, y: 540, z: 4.2, label: 'Dehumidifier' },
                  { x: 24, y: 210, z: 8.0, label: 'Air Purifier' },
                ],
              },
              {
                id: 'compute',
                name: 'Compute',
                points: [
                  { x: 20, y: 310, z: 24, label: 'Haus Hub' },
                  { x: 22, y: 145, z: 16, label: 'NVR Node' },
                  { x: 25, y: 65, z: 12, label: 'NAS' },
                ],
              },
            ],
          }}
        />

        <ChartCard
          id="storyboard-chart-treemap"
          title="Monthly Consumption Share (Treemap)"
          height={200}
          spec={{
            kind: 'treemap',
            unit: 'kWh',
            precision: 0,
            colors,
            treemap: [
              { id: 'hvac', label: 'Climate', value: 240 },
              { id: 'ev', label: 'EV Charger', value: 165 },
              { id: 'lab', label: 'Servers', value: 112 },
              { id: 'kitchen', label: 'Kitchen', value: 84 },
              { id: 'wash', label: 'Laundry', value: 52 },
              { id: 'lights', label: 'Lights', value: 34 },
            ],
          }}
        />
      </Grid>

      <Row align="center" gapPx={12}>
        <Text size={11.5} tone="muted">
          Inline sparkline:
        </Text>
        <HausChart
          id="storyboard-chart-sparkline"
          kind="sparkline"
          width={160}
          height={34}
          colors={colors}
          series={[
            {
              id: 'spark',
              name: 'CPU',
              data: [18, 22, 19, 34, 48, 36, 29, 41, 52, 46, 38, 42].map((y, x) => ({ x, y })),
            },
          ]}
        />
      </Row>
    </Stack>
  );
}
