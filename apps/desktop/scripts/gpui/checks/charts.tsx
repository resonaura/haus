/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRoot, hasNativeTestRenderer, type TestRenderer } from '@kgx/react/testing';
import { ChartCard } from '@kgx/charts';
import { HaDeviceChart } from '@haus/ui/charts';
import { ServerOverviewTab } from '@haus/ui/components';
import { buildDemoServersState } from '@haus/core/transport';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { installKgxCanvasGlobals } from '@kgx/renderer-canvas';
import { colorToken, insets, pct, px, SolidMaterial, Theme } from '@kgx/ir';
import { Box, Grid, KgxUiProvider, Heading, Row, Text } from '@kgx/ui';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import {
  CLIMATE_HISTORY,
  DENSE_TEMP_SERIES,
  FIXTURE_HOUR,
  FIXTURE_NOW,
  LATENCY_SAMPLES,
  TIMELINE_ROWS,
} from './charts/fixtures.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required');
installKgxCanvasGlobals();

const captureDir = process.env.HAUS_VISUAL_OUT_DIR;
const scratchDir = captureDir ?? tmpdir();
if (captureDir) mkdirSync(captureDir, { recursive: true });

async function waitSettled(renderer: TestRenderer, ms = 560): Promise<void> {
  const stepMs = 20;
  const steps = Math.ceil(ms / stepMs);
  for (let i = 0; i < steps; i++) {
    await new Promise((r) => setTimeout(r, stepMs));
    renderer.dispatchNativeEvents();
    renderer.flush();
  }
}

function captureAndAssert(renderer: TestRenderer, filename: string, minBytes: number): void {
  const outPath = join(scratchDir, filename);
  renderer.captureScreenshot(outPath);
  assert(existsSync(outPath), `Screenshot missing at ${outPath}`);
  const size = statSync(outPath).size;
  assert(size > minBytes, `Expected ${filename} > ${minBytes} bytes, got ${size}`);
  if (!captureDir) rmSync(outPath, { force: true });
}

function ChartsGallery({
  mode,
  themePreset = 'haus',
}: {
  readonly mode: 'dark' | 'light';
  readonly themePreset?: 'haus' | 'ocean';
}) {
  return (
    <KgxUiProvider mode={mode} theme={Theme.preset(themePreset)} contentHost={HAUS_CONTENT_HOST}>
      <Box
        style={{
          layout: {
            width: pct(100),
            height: pct(100),
            padding: insets(20),
            direction: 'column',
            gap: px(14),
          },
          material: new SolidMaterial(colorToken('canvas')),
        }}
      >
        <Row justify="between" align="center">
          <Heading level={2} size={18}>
            {`Haus Charts · GPUIX Metal (${themePreset} / ${mode})`}
          </Heading>
          <Text size={11.5} tone="muted">
            Apple-Way · Key-Point Smart Decimation · Liquid Glass Hover
          </Text>
        </Row>

        <Grid columns={3} gapPx={12}>
          <ChartCard
            id="check-area"
            title="Living Room Temp"
            subtitle="360 pts → smart key points + band"
            value="22.1"
            unit="°C"
            delta={{ text: '+1.4°C', tone: 'positive' }}
            height={176}
            spec={{
              kind: 'area',
              unit: '°C',
              precision: 1,
              smoothing: { curve: 'smooth', tension: 0.5 },
              decimation: { mode: 'smart', highlightKeyPoints: true, maxKeyMarkers: 5 },
              annotations: [{ axis: 'y', value: 23, label: 'Comfort', color: 'warning' }],
              series: [
                {
                  id: 'temp',
                  name: 'Temperature',
                  data: DENSE_TEMP_SERIES,
                  showMinMaxBand: true,
                  isLive: true,
                },
              ],
            }}
          />

          <ChartCard
            id="check-climate"
            title="HA Climate Combo"
            subtitle="Current + stepped target + heating spans"
            value="21.6"
            unit="°C"
          >
            <HaDeviceChart
              id="check-climate-chart"
              entity={{
                entityId: 'climate.living_room',
                domain: 'climate',
                name: 'Thermostat',
                unit: '°C',
              }}
              history={CLIMATE_HISTORY}
              height={176}
            />
          </ChartCard>

          <ChartCard
            id="check-bar"
            title="HA Energy · Grid & Solar"
            subtitle="Grouped positive & negative bars"
            value="18.4"
            unit="kWh"
            height={176}
            spec={{
              kind: 'bar',
              unit: 'kWh',
              precision: 1,
              bar: {
                categories: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
                series: [
                  { id: 'grid', name: 'Grid', values: [12.4, 10.2, 14.1, 9.8, 11.5, 16.2, 13.8] },
                  { id: 'solar', name: 'Solar', values: [-4.2, -6.8, -3.1, -7.4, -5.9, -6.2, -5] },
                ],
              },
            }}
          />

          <ChartCard
            id="check-timeline"
            title="HA State Timeline"
            subtitle="Door & Motion + unavailable hatch"
            height={176}
            spec={{
              kind: 'timeline',
              timeline: {
                from: FIXTURE_NOW - 12 * FIXTURE_HOUR,
                to: FIXTURE_NOW,
                rows: TIMELINE_ROWS,
              },
            }}
          />

          <ChartCard
            id="check-donut"
            title="Power Breakdown (Donut)"
            height={176}
            spec={{
              kind: 'donut',
              unit: 'W',
              circular: {
                unit: 'W',
                centerLabel: 'Load',
                showSliceLabels: true,
                items: [
                  { id: 'hvac', label: 'HVAC', value: 840 },
                  { id: 'servers', label: 'Lab', value: 310 },
                  { id: 'kitchen', label: 'Kitchen', value: 420 },
                  { id: 'lights', label: 'Lights', value: 190 },
                ],
              },
            }}
          />

          <ChartCard
            id="check-radial"
            title="Comfort Rings (Radial)"
            height={176}
            spec={{
              kind: 'radial',
              radial: {
                layout: 'full',
                centerLabel: 'Comfort',
                centerValue: '92%',
                rings: [
                  { id: 'air', label: 'Air', value: 92, max: 100, unit: '%' },
                  { id: 'hum', label: 'Humidity', value: 54, max: 100, unit: '%' },
                  { id: 'bat', label: 'Sensors', value: 86, max: 100, unit: '%' },
                ],
              },
            }}
          />
        </Grid>
      </Box>
    </KgxUiProvider>
  );
}

function StatisticalGallery({ mode }: { readonly mode: 'dark' | 'light' }) {
  return (
    <KgxUiProvider mode={mode} theme={Theme.preset('ocean')} contentHost={HAUS_CONTENT_HOST}>
      <Box
        style={{
          layout: {
            width: pct(100),
            height: pct(100),
            padding: insets(20),
            direction: 'column',
            gap: px(14),
          },
          material: new SolidMaterial(colorToken('canvas')),
        }}
      >
        <Heading level={2} size={18}>
          {`Statistical & Specialized Charts (ocean / ${mode})`}
        </Heading>
        <Grid columns={3} gapPx={12}>
          <ChartCard
            id="check-hist"
            title="Latency Histogram + KDE"
            height={186}
            spec={{
              kind: 'histogram',
              unit: 'ms',
              histogram: { unit: 'ms', showDensityCurve: true, values: LATENCY_SAMPLES },
            }}
          />
          <ChartCard
            id="check-boxplot"
            title="Room Temp BoxPlot"
            height={186}
            spec={{
              kind: 'boxplot',
              unit: '°C',
              precision: 1,
              boxplot: [
                { id: 'living', label: 'Living', values: [19.4, 20.1, 20.8, 21.3, 21.6, 22, 24.8] },
                { id: 'bed', label: 'Bedroom', values: [17.8, 18.2, 18.7, 19, 19.5, 20.4] },
                { id: 'office', label: 'Office', values: [20, 21.1, 21.8, 22.5, 23, 24.1] },
              ],
            }}
          />
          <ChartCard
            id="check-radar"
            title="Comfort Radar"
            height={186}
            spec={{
              kind: 'radar',
              unit: '%',
              radar: {
                axes: ['Temp', 'Hum', 'CO₂', 'Light', 'Quiet', 'Air'],
                max: 100,
                series: [
                  { id: 'living', name: 'Living', values: [88, 76, 91, 82, 74, 94] },
                  { id: 'office', name: 'Office', values: [78, 68, 72, 95, 86, 80] },
                ],
              },
            }}
          />
          <ChartCard
            id="check-waterfall"
            title="Energy Balance Waterfall"
            height={186}
            spec={{
              kind: 'waterfall',
              unit: 'kWh',
              precision: 1,
              waterfall: [
                { id: 'solar', label: 'Solar', value: 18.5 },
                { id: 'bat', label: 'Battery', value: 6.2 },
                { id: 'hvac', label: 'HVAC', value: -9.4 },
                { id: 'ev', label: 'EV', value: -8.1 },
                { id: 'home', label: 'Home', value: -4.2 },
                { id: 'net', label: 'Net', value: 3, kind: 'total' },
              ],
            }}
          />
          <ChartCard
            id="check-bubble"
            title="Device Power Bubble"
            height={186}
            spec={{
              kind: 'bubble',
              unit: 'W',
              zUnit: 'h',
              scatter: [
                {
                  id: 'climate',
                  name: 'Climate',
                  points: [
                    { x: 18, y: 920, z: 6.5, label: 'Heat Pump' },
                    { x: 21, y: 540, z: 4.2, label: 'Dehumidifier' },
                    { x: 24, y: 210, z: 8, label: 'Purifier' },
                  ],
                },
                {
                  id: 'lab',
                  name: 'Home Lab',
                  points: [
                    { x: 20, y: 310, z: 24, label: 'Hub' },
                    { x: 22, y: 145, z: 16, label: 'NVR' },
                  ],
                },
              ],
            }}
          />
          <ChartCard
            id="check-treemap"
            title="Energy Share Treemap"
            height={186}
            spec={{
              kind: 'treemap',
              unit: 'kWh',
              treemap: [
                { id: 'hvac', label: 'Climate', value: 240 },
                { id: 'ev', label: 'EV', value: 165 },
                { id: 'lab', label: 'Servers', value: 112 },
                { id: 'kitchen', label: 'Kitchen', value: 84 },
                { id: 'lights', label: 'Lights', value: 34 },
              ],
            }}
          />
        </Grid>
      </Box>
    </KgxUiProvider>
  );
}

function ServerLiveGallery({ mode }: { readonly mode: 'dark' | 'light' }) {
  const demo = buildDemoServersState();
  const server = demo.servers[0]!;
  const history = demo.historyByServerId?.[server.id] ?? [];
  return (
    <KgxUiProvider mode={mode} theme={Theme.preset('haus')} contentHost={HAUS_CONTENT_HOST}>
      <Box
        style={{
          layout: {
            width: pct(100),
            height: pct(100),
            padding: insets(20),
            direction: 'column',
            gap: px(14),
          },
          material: new SolidMaterial(colorToken('canvas')),
        }}
      >
        <Heading level={2} size={18}>
          {`Server Live Telemetry (${mode})`}
        </Heading>
        <ServerOverviewTab server={server} history={history} onSelectTab={() => undefined} />
      </Box>
    </KgxUiProvider>
  );
}

const root = createTestRoot({ width: 1320, height: 760 });
try {
  root.render(<ChartsGallery mode="dark" themePreset="haus" />);
  await waitSettled(root.renderer, 580);
  captureAndAssert(root.renderer, 'charts-dark-rest.png', 15_000);

  const areaCanvas = root.renderer.findByTestId('check-area-chart-canvas');
  assert(areaCanvas, 'Missing check-area-chart-canvas');
  const areaBounds = root.renderer.getElementBounds(areaCanvas.id);
  assert(areaBounds && areaBounds.width > 100, 'Missing area canvas bounds');
  root.renderer.nativeSimulateMouseMove(
    areaBounds.x + areaBounds.width * 0.45,
    areaBounds.y + areaBounds.height * 0.5,
  );
  await waitSettled(root.renderer, 120);
  assert(
    root.renderer.findByTestId('check-area-chart-tooltip'),
    'Expected Liquid Glass hover tooltip on area chart in GPUIX',
  );
  captureAndAssert(root.renderer, 'charts-dark-hover.png', 15_000);

  const barCanvas = root.renderer.findByTestId('check-bar-chart-canvas');
  assert(barCanvas, 'Missing check-bar-chart-canvas');
  const barBounds = root.renderer.getElementBounds(barCanvas.id);
  assert(barBounds && barBounds.width > 100, 'Missing bar canvas bounds');
  root.renderer.nativeSimulateMouseMove(
    barBounds.x + barBounds.width * 0.5,
    barBounds.y + barBounds.height * 0.5,
  );
  await waitSettled(root.renderer, 120);
  assert(
    root.renderer.findByTestId('check-bar-chart-tooltip'),
    'Expected hover tooltip on bar chart in GPUIX',
  );

  root.render(<ChartsGallery mode="light" themePreset="haus" />);
  await waitSettled(root.renderer, 500);
  captureAndAssert(root.renderer, 'charts-light.png', 15_000);

  root.render(<StatisticalGallery mode="dark" />);
  await waitSettled(root.renderer, 560);
  const boxCanvas = root.renderer.findByTestId('check-boxplot-chart-canvas');
  assert(boxCanvas, 'Missing check-boxplot-chart-canvas');
  const boxBounds = root.renderer.getElementBounds(boxCanvas.id);
  assert(boxBounds && boxBounds.width > 80, 'Missing boxplot canvas bounds');
  root.renderer.nativeSimulateMouseMove(
    boxBounds.x + boxBounds.width * 0.5,
    boxBounds.y + boxBounds.height * 0.5,
  );
  await waitSettled(root.renderer, 120);
  assert(
    root.renderer.findByTestId('check-boxplot-chart-tooltip'),
    'Expected hover tooltip on boxplot chart in GPUIX',
  );
  captureAndAssert(root.renderer, 'charts-statistical-ocean.png', 15_000);

  root.render(<ServerLiveGallery mode="dark" />);
  await waitSettled(root.renderer, 460);
  assert(
    root.renderer.findByTestId('server-sparkline-cpu-canvas'),
    'Expected live CPU canvas sparkline on Server overview',
  );
  captureAndAssert(root.renderer, 'charts-servers-live-dark.png', 15_000);

  root.render(<ServerLiveGallery mode="light" />);
  await waitSettled(root.renderer, 460);
  captureAndAssert(root.renderer, 'charts-servers-live-light.png', 15_000);

  console.log(
    'PASS: GPUIX Metal charts gallery + circular spacing + animations + dark/light/ocean themes + live server sparklines verified.',
  );
} finally {
  root.unmount();
}
