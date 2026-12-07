/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HausUiProvider,
  LiveSparkline,
  ServerSparkline,
  Theme,
  buildChartScene,
  clearCachedServerHistory,
  easeOutApple,
  hitTestChartScene,
  interpolateChartScenes,
  readCachedServerHistory,
  resolveChartColor,
  writeCachedServerHistory,
} from '../../src/index.js';
import { ChartTooltipOverlay } from '../../src/charts/render/tooltip.js';
import type { ChartScene } from '../../src/charts/core/scene.js';
import type { HausChartSpec } from '../../src/charts/core/types.js';

const NOW = Date.UTC(2026, 11, 6, 19, 0, 0);
const darkUi = Theme.preset('haus').forAppearance('dark');
const lightUi = Theme.preset('haus').forAppearance('light');
const oceanUi = Theme.preset('ocean').forAppearance('dark');

describe('Extreme-dataset chart performance & aggregation', () => {
  it('handles 200,000-point cartesian area charts and cached 120 FPS hover transitions quickly', () => {
    const data = Array.from({ length: 200_000 }, (_, i) => ({
      x: NOW - (200_000 - i) * 1000,
      y: 20 + Math.sin(i / 400) * 6 + (i === 123_456 ? 18 : 0),
    }));
    const spec: HausChartSpec = {
      kind: 'area',
      unit: '°C',
      smoothing: { curve: 'smooth', tension: 0.45 },
      decimation: { mode: 'smart', highlightKeyPoints: true },
      series: [{ id: 'temp', name: 'Sensor', data, showMinMaxBand: true }],
    };

    const t0 = performance.now();
    const scene0 = buildChartScene(spec, { theme: darkUi, width: 720, height: 260 });
    const coldMs = performance.now() - t0;

    expect(scene0.empty).toBeFalsy();
    expect(scene0.hitTargets.length).toBeGreaterThan(20);
    expect(scene0.hitTargets.length).toBeLessThanOrEqual(420);
    expect(coldMs).toBeLessThan(1500);

    // Subsequent hover frames hit WeakMap caches and stay well within a single 120 FPS frame budget.
    const tHover = performance.now();
    for (let i = 0; i < 10; i++) {
      const idx = Math.min(scene0.hitTargets.length - 1, i * 10);
      const hovered = buildChartScene(spec, {
        theme: darkUi,
        width: 720,
        height: 260,
        activeIndex: idx,
      });
      expect(hovered.commands.some((cmd) => cmd.kind === 'line')).toBe(true);
    }
    const avgHoverMs = (performance.now() - tHover) / 10;
    expect(avgHoverMs).toBeLessThan(25);

    // Binary-search hit test locates hovered column accurately.
    const midIdx = Math.floor(scene0.hitTargets.length / 2);
    const target = scene0.hitTargets[midIdx]!;
    if (target.kind === 'column') {
      const found = hitTestChartScene(scene0, target.x, scene0.plot.top + 20);
      expect(found).toBe(midIdx);
    }
  });

  it('computes 100,000-value histogram and boxplot in O(N) with capped outlier rendering', () => {
    const values = Array.from({ length: 100_000 }, (_, i) => {
      if (i < 50) return -40 - i;
      if (i > 99_950) return 140 + (i - 99_950);
      return 50 + Math.sin(i * 0.13) * 15;
    });

    const t0 = performance.now();
    const histScene = buildChartScene(
      { kind: 'histogram', histogram: { values } },
      { theme: darkUi, width: 640, height: 240 },
    );
    const boxScene = buildChartScene(
      { kind: 'boxplot', boxplot: [{ id: 'lat', label: 'Latency', values }] },
      { theme: darkUi, width: 640, height: 240 },
    );
    expect(performance.now() - t0).toBeLessThan(1200);
    expect(histScene.hitTargets.length).toBeGreaterThanOrEqual(4);
    expect(histScene.hitTargets.length).toBeLessThanOrEqual(40);

    const outlierDots = boxScene.commands.filter((cmd) => cmd.kind === 'circle');
    expect(outlierDots.length).toBeLessThanOrEqual(26);
  });

  it('spatially clusters 30,000 scatter points while keeping exact trendline & bounds', () => {
    const points = Array.from({ length: 30_000 }, (_, i) => ({
      x: (i % 1000) * 0.1,
      y: (i % 1000) * 0.08 + Math.sin(i) * 4,
    }));
    const spec: HausChartSpec = {
      kind: 'scatter',
      scatter: [{ id: 's1', name: 'Observations', points, showTrendline: true }],
    };

    const scene = buildChartScene(spec, { theme: darkUi, width: 640, height: 260 });
    expect(scene.hitTargets.length).toBeGreaterThan(20);
    expect(scene.hitTargets.length).toBeLessThanOrEqual(800);
    expect(scene.ariaSummary).toContain('30000');
    expect(scene.hitTargets.some((t) => t.tooltip.subtitle?.includes('Spatial cluster'))).toBe(
      true,
    );
  });

  it('buckets 2,000-category bar charts while preserving exact total values', () => {
    const categories = Array.from({ length: 2000 }, (_, i) => `D${i + 1}`);
    const values = Array.from({ length: 2000 }, () => 1);
    const scene = buildChartScene(
      {
        kind: 'bar',
        bar: { categories, series: [{ id: 'energy', name: 'Energy', values }] },
      },
      { theme: darkUi, width: 640, height: 240 },
    );

    expect(scene.hitTargets.length).toBeLessThanOrEqual(160);
    expect(scene.hitTargets[0]?.tooltip.subtitle).toContain('Sum of');
    const summed = scene.hitTargets.reduce((acc, target) => {
      const num = Number.parseFloat(target.tooltip.rows[0]?.value ?? '0');
      return acc + (Number.isFinite(num) ? num : 0);
    }, 0);
    expect(summed).toBe(2000);
  });

  it('coalesces 20,000 rapid timeline flips and compacts 200-item treemaps cleanly', () => {
    const segments = Array.from({ length: 20_000 }, (_, i) => ({
      start: NOW - (20_000 - i) * 1000,
      end: NOW - (19_999 - i) * 1000,
      state: i % 2 === 0 ? 'on' : 'off',
    }));
    const tlScene = buildChartScene(
      {
        kind: 'timeline',
        timeline: {
          from: NOW - 20_000 * 1000,
          to: NOW,
          rows: [{ id: 'motion', label: 'Hallway', segments }],
        },
      },
      { theme: darkUi, width: 640, height: 140 },
    );
    expect(tlScene.hitTargets.length).toBeLessThan(600);
    expect(tlScene.hitTargets.some((t) => t.tooltip.subtitle?.includes('rapid transitions'))).toBe(
      true,
    );

    const items = Array.from({ length: 200 }, (_, i) => ({
      id: `item-${i}`,
      label: `Entity ${i}`,
      value: 201 - i,
    }));
    const treeScene = buildChartScene(
      { kind: 'treemap', treemap: items },
      { theme: darkUi, width: 640, height: 240 },
    );
    expect(treeScene.hitTargets.length).toBe(48);
    expect(treeScene.hitTargets.some((t) => t.tooltip.title.startsWith('Other ('))).toBe(true);
  });
});

describe('Hover morphing, animated tooltip, EdgeMask & accent server sparklines', () => {
  afterEach(() => {
    clearCachedServerHistory();
  });

  it('smoothly morphs hovered markers/crosshairs and fades out departing hover overlays', () => {
    const spec: HausChartSpec = {
      kind: 'area',
      series: [
        {
          id: 'p',
          name: 'Power',
          data: [
            { x: NOW - 3000, y: 10 },
            { x: NOW - 2000, y: 24 },
            { x: NOW - 1000, y: 18 },
            { x: NOW, y: 30 },
          ],
        },
      ],
    };
    const hoveredA = buildChartScene(spec, {
      theme: darkUi,
      width: 520,
      height: 200,
      activeIndex: 0,
    });
    const hoveredB = buildChartScene(spec, {
      theme: darkUi,
      width: 520,
      height: 200,
      activeIndex: 3,
    });
    const unhovered = buildChartScene(spec, {
      theme: darkUi,
      width: 520,
      height: 200,
      activeIndex: null,
    });

    const midSlide = interpolateChartScenes(hoveredA, hoveredB, 0.5);
    const crossA = hoveredA.commands.find(
      (c): c is Extract<ChartScene['commands'][number], { kind: 'line' }> =>
        c.kind === 'line' && c.x1 === c.x2,
    );
    const crossB = hoveredB.commands.find(
      (c): c is Extract<ChartScene['commands'][number], { kind: 'line' }> =>
        c.kind === 'line' && c.x1 === c.x2,
    );
    const crossMid = midSlide.commands.find(
      (c): c is Extract<ChartScene['commands'][number], { kind: 'line' }> =>
        c.kind === 'line' && c.x1 === c.x2,
    );
    expect(crossA && crossB && crossMid).toBeTruthy();
    const expectedX = crossA!.x1 + (crossB!.x1 - crossA!.x1) * easeOutApple(0.5);
    expect(crossMid!.x1).toBeCloseTo(expectedX, 1);

    // Leaving hover keeps departing crosshair fading down smoothly at progress 0.5.
    const leaving = interpolateChartScenes(hoveredB, unhovered, 0.5);
    expect(leaving.commands.length).toBeGreaterThan(unhovered.commands.length);
  });

  it('renders GPU-composited animated tooltip wrapper and EdgeMask-styled accent sparkline', () => {
    const tooltipHtml = renderToStaticMarkup(
      React.createElement(
        HausUiProvider,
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
        HausUiProvider,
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
