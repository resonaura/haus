/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { KgxUiProvider } from '@kgx/ui';
import { LiveSparkline, resolveChartColor } from '@kgx/charts';
import {
  ServerSparkline,
  clearCachedServerHistory,
  readCachedServerHistory,
  writeCachedServerHistory,
} from '../../src/index.js';
import { Theme } from '@kgx/ir';
import { ChartTooltipOverlay } from '@kgx/charts';

const NOW = Date.UTC(2026, 11, 6, 19, 0, 0);
const darkUi = Theme.preset('haus').forAppearance('dark');
const lightUi = Theme.preset('haus').forAppearance('light');
const oceanUi = Theme.preset('ocean').forAppearance('dark');

describe('Hover morphing, animated tooltip, EdgeMask & accent server sparklines', () => {
  afterEach(() => {
    clearCachedServerHistory();
  });

  it('renders GPU-composited animated tooltip wrapper and EdgeMask-styled accent sparkline', () => {
    const tooltipHtml = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'dark', theme: Theme.preset('haus') },
        React.createElement(ChartTooltipOverlay, {
          idPrefix: 't-hover',
          tooltip: {
            key: 'k1',
            title: '12:30',
            anchorX: 140,
            anchorY: 60,
            rows: [{ label: 'Temp', value: '22.4 °C', color: '#3b82f6' }],
          },
          containerWidth: 420,
          containerHeight: 200,
        }),
      ),
    );
    expect(tooltipHtml).toContain('t-hover-tooltip');
    expect(tooltipHtml).toContain('translate3d(');
    expect(tooltipHtml).toContain('22.4 °C');
    expect(tooltipHtml).not.toContain('NaN');

    // Verify accent token mapping: crisp light monochrome in dark Haus, dark monochrome in light Haus, chromatic in Ocean.
    const parseRgb = (css: string) => css.match(/\d+/g)?.slice(0, 3).map(Number) ?? [0, 0, 0];
    const [dr, dg, db] = parseRgb(resolveChartColor('accent', darkUi, '#888'));
    const [lr, lg, lb] = parseRgb(resolveChartColor('accent', lightUi, '#888'));
    const [or, , ob] = parseRgb(resolveChartColor('accent', oceanUi, '#888'));
    expect(dr).toBe(dg);
    expect(dg).toBe(db);
    expect(dr).toBeGreaterThan(200);
    expect(lr).toBe(lg);
    expect(lg).toBe(lb);
    expect(lr).toBeLessThan(50);
    expect(or).not.toBe(ob);

    // Verify EdgeMask CSS compilation on LiveSparkline & ServerSparkline.
    const samples = [
      { time: NOW - 20_000, cpu: 0.25, memory: 0.48, swap: 0.08 },
      { time: NOW - 10_000, cpu: 0.31, memory: 0.49, swap: 0.08 },
      { time: NOW, cpu: 0.28, memory: 0.5, swap: 0.09 },
    ];
    const sparkHtml = renderToStaticMarkup(
      React.createElement(
        KgxUiProvider,
        { mode: 'light', theme: Theme.preset('haus') },
        React.createElement(ServerSparkline, { history: samples, field: 'cpu' }),
        React.createElement(LiveSparkline, {
          samples: samples.map((s) => ({ time: s.time, value: s.cpu })),
          color: 'accent',
          edgeFadePx: { left: 26 },
        }),
      ),
    );
    expect(sparkHtml).toContain('mask-image');
    expect(sparkHtml).toContain('linear-gradient(to right, transparent 0, #000 calc(26px');
  });

  it('persists server telemetry across navigation, isolates demo vs live, and re-anchors older history', () => {
    const baseTime = NOW;
    const liveSamples = Array.from({ length: 12 }, (_, i) => ({
      time: baseTime - (12 - i) * 1000,
      cpu: 0.2 + i * 0.02,
      memory: 0.5,
      swap: 0.05,
    }));
    writeCachedServerHistory('live', { 'hub-main': liveSamples }, baseTime);
    writeCachedServerHistory(
      'demo',
      { 'demo-1': [{ time: baseTime, cpu: 0.9, memory: 0.9, swap: 0.9 }] },
      baseTime,
    );

    // Quick return (10s later): preserves exact timestamps and isolates live from demo.
    const quickReturn = readCachedServerHistory('live', baseTime + 10_000);
    expect(quickReturn['hub-main']?.length).toBe(12);
    expect(quickReturn['hub-main']?.[11]?.time).toBe(liveSamples[11]!.time);
    expect(quickReturn['demo-1']).toBeUndefined();

    // Longer absence (5m later): re-anchors recent profile right behind `now` so charts aren't blank.
    const laterNow = baseTime + 5 * 60_000;
    const laterReturn = readCachedServerHistory('live', laterNow);
    expect(laterReturn['hub-main']?.length).toBe(12);
    expect(laterReturn['hub-main']?.[11]?.time).toBe(laterNow - 1500);
    expect(laterReturn['hub-main']?.[11]?.cpu).toBeCloseTo(liveSamples[11]!.cpu!, 6);

    // Very stale (> 30m): pruned cleanly.
    const expired = readCachedServerHistory('live', baseTime + 35 * 60_000);
    expect(expired['hub-main']).toBeUndefined();
  });
});
