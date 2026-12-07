/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  Theme,
  applyValueSmoothing,
  buildChartScene,
  buildCurveCommands,
  buildHaHistoryChartSpec,
  buildHaStatisticsChartSpec,
  computeBoxPlotStats,
  computeHistogramBins,
  computeTreemapLayout,
  decimateSeriesPoints,
  formatHaStateLabel,
  hitTestChartScene,
  identifyKeyPoints,
  paintChartSceneToCanvas,
  resolveChartTheme,
  resolveHaEntityChartProfile,
  resolveThresholdColor,
  serializeChartSceneToSvg,
  type HausChartSpec,
} from '../../src/index.js';
import { createNativeCanvas } from '../../src/gpui/canvas/element.js';

const NOW = Date.UTC(2026, 11, 6, 18, 0, 0);
const HOUR = 3_600_000;

describe('Haus Charts Engine — Core, Decimation, Smoothing, Themes, HA & Renderers', () => {
  const darkHaus = Theme.haus.forAppearance('dark');
  const lightHaus = Theme.haus.forAppearance('light');
  const darkOcean = Theme.preset('ocean').forAppearance('dark');

  it('decimates 10,000 dense samples to key points while strictly preserving spikes, troughs, and gaps', () => {
    const dense = Array.from({ length: 10_000 }, (_, i) => {
      if (i >= 4500 && i < 4520) return { x: i, y: null }; // offline gap
      let y = 20 + Math.sin(i / 250) * 3;
      if (i === 1234) y = 49.5; // sharp spike
      if (i === 7654) y = -6.25; // sharp trough
      return { x: i, y };
    });

    const sampled = decimateSeriesPoints(dense, 480, { mode: 'smart', maxPoints: 90 });
    const nonNull = sampled.filter((item): item is NonNullable<typeof item> => item !== null);
    const hasGap = sampled.some((item) => item === null);

    expect(hasGap).toBe(true);
    expect(nonNull.length).toBeLessThanOrEqual(110);
    expect(nonNull.some((d) => d.point.y === 49.5)).toBe(true);
    expect(nonNull.some((d) => d.point.y === -6.25)).toBe(true);

    const keyPts = identifyKeyPoints(nonNull, 5);
    expect(keyPts.length).toBeLessThanOrEqual(5);
    expect(keyPts.some((p) => p.keyKind === 'max' && p.point.y === 49.5)).toBe(true);
    expect(keyPts.some((p) => p.keyKind === 'min' && p.point.y === -6.25)).toBe(true);
  });

  it('generates configurable linear, step, monotone cubic smooth, and pre-smoothed curves without overshoot', () => {
    const pts = [
      { x: 0, y: 100 },
      { x: 50, y: 100 },
      { x: 100, y: 20 },
      { x: 150, y: 20 },
      { x: 200, y: 90 },
    ];

    const linear = buildCurveCommands(pts, 'linear', 0);
    expect(linear.every((c) => c.op === 'M' || c.op === 'L')).toBe(true);

    const step = buildCurveCommands(pts, 'step-after', 0);
    expect(step.length).toBe(1 + (pts.length - 1) * 2);

    const smooth = buildCurveCommands(pts, 'smooth', 0.65);
    const cubics = smooth.filter((c) => c.op === 'C');
    expect(cubics.length).toBe(pts.length - 1);
    // Fritsch-Carlson monotone tangents keep flat plateaus at exact flat Y (no artificial overshoot)
    for (const seg of cubics) {
      if (seg.op === 'C') {
        expect(seg.cy1).toBeGreaterThanOrEqual(19.9);
        expect(seg.cy1).toBeLessThanOrEqual(100.1);
        expect(seg.cy2).toBeGreaterThanOrEqual(19.9);
        expect(seg.cy2).toBeLessThanOrEqual(100.1);
      }
    }

    const noisy = [10, 18, 11, 19, 12, 20, 14];
    const smoothed = applyValueSmoothing(noisy, 0.8);
    expect(smoothed[0]).toBe(10); // endpoints pinned
    expect(smoothed[smoothed.length - 1]).toBe(14);
    expect(Math.abs((smoothed[2] ?? 0) - 11)).toBeGreaterThan(0.5);
  });

  it('adapts palettes and surfaces cleanly to dark/light themes, presets, and custom color overrides', () => {
    const darkPalette = resolveChartTheme(darkHaus);
    const lightPalette = resolveChartTheme(lightHaus);
    const oceanPalette = resolveChartTheme(darkOcean);
    const customPalette = resolveChartTheme(darkHaus, {
      palette: ['#ff3b30', '#34c759', 'info'],
      accent: '#ff9500',
      gridColor: 'rgba(120, 140, 255, 0.2)',
    });

    expect(darkPalette.mode).toBe('dark');
    expect(lightPalette.mode).toBe('light');
    expect(darkPalette.textPrimary).not.toBe(lightPalette.textPrimary);
    expect(darkPalette.grid).not.toBe(lightPalette.grid);
    expect(oceanPalette.palette[0]).not.toBe(darkPalette.palette[0]);
    expect(customPalette.accent).toBe('rgb(255, 149, 0)');
    expect(customPalette.palette[0]).toBe('rgb(255, 59, 48)');
    expect(customPalette.palette[1]).toBe('rgb(52, 199, 89)');

    const lowBatteryColor = resolveThresholdColor(
      12,
      [
        { value: 0, color: 'critical' },
        { value: 20, color: 'warning' },
        { value: 50, color: 'success' },
      ],
      darkHaus,
      '#fff',
    );
    expect(lowBatteryColor).toBe(darkPalette.negative);
  });

  it('maps Home Assistant device domains, device_classes, and state_classes to canonical chart presentations', () => {
    expect(resolveHaEntityChartProfile({ entityId: 'climate.living_room' }).presentation).toBe(
      'climate',
    );
    expect(
      resolveHaEntityChartProfile({
        entityId: 'sensor.grid_import',
        deviceClass: 'energy',
        stateClass: 'total_increasing',
        unit: 'kWh',
      }).presentation,
    ).toBe('bar');
    expect(
      resolveHaEntityChartProfile({
        entityId: 'binary_sensor.front_door',
        deviceClass: 'door',
      }).presentation,
    ).toBe('timeline');
    expect(formatHaStateLabel('on', 'binary_sensor', 'door')).toBe('Open');
    expect(formatHaStateLabel('off', 'binary_sensor', 'motion')).toBe('Clear');
    expect(formatHaStateLabel('on', 'binary_sensor', 'moisture')).toBe('Wet');

    // Climate combo build with active heating spans + current & target series
    const climateSpec = buildHaHistoryChartSpec(
      { entityId: 'climate.living_room', domain: 'climate', name: 'Thermostat', unit: '°C' },
      [
        {
          at: NOW - 4 * HOUR,
          state: 'heat',
          attributes: { current_temperature: 19.5, temperature: 22, hvac_action: 'heating' },
        },
        {
          at: NOW - 2 * HOUR,
          state: 'heat',
          attributes: { current_temperature: 21.8, temperature: 22, hvac_action: 'idle' },
        },
        {
          at: NOW,
          state: 'heat',
          attributes: { current_temperature: 22.0, temperature: 21, hvac_action: 'idle' },
        },
      ],
      darkHaus,
    );
    expect(climateSpec.kind).toBe('mixed');
    if (climateSpec.kind === 'mixed') {
      expect(climateSpec.series.length).toBe(2);
      expect(climateSpec.spans?.length).toBeGreaterThan(0);
    }

    // Binary sensor timeline with unavailable gap
    const doorSpec = buildHaHistoryChartSpec(
      { entityId: 'binary_sensor.front_door', deviceClass: 'door', name: 'Front Door' },
      [
        { at: NOW - 3 * HOUR, state: 'off' },
        { at: NOW - 2 * HOUR, state: 'on' },
        { at: NOW - HOUR, state: 'unavailable' },
      ],
      darkHaus,
      { from: NOW - 3 * HOUR, to: NOW },
    );
    expect(doorSpec.kind).toBe('timeline');
    if (doorSpec.kind === 'timeline') {
      expect(doorSpec.timeline.rows[0]?.segments.length).toBe(3);
      expect(doorSpec.timeline.rows[0]?.segments[1]?.label).toBe('Open');
      expect(doorSpec.timeline.rows[0]?.segments[2]?.unavailable).toBe(true);
    }

    // Long-term statistics with mean + min/max confidence band vs energy sum bar
    const meanStats = buildHaStatisticsChartSpec(
      { entityId: 'sensor.temp', unit: '°C', hasMean: true, hasSum: false },
      [
        { start: NOW - 2 * HOUR, mean: 20.5, min: 19.8, max: 21.2 },
        { start: NOW - HOUR, mean: 21.3, min: 20.4, max: 22.1 },
      ],
    );
    expect(meanStats.kind).toBe('area');

    const energyStats = buildHaStatisticsChartSpec(
      {
        entityId: 'sensor.solar_energy',
        deviceClass: 'energy',
        unit: 'kWh',
        hasMean: false,
        hasSum: true,
      },
      [
        { start: NOW - 2 * HOUR, sum: 1.4, change: 1.4 },
        { start: NOW - HOUR, sum: 3.1, change: 1.7 },
      ],
    );
    expect(energyStats.kind).toBe('bar');
  });

  it('compiles all 16 chart types into valid scenes with hit-testing, Skia Canvas2D pixels, and SVG markup', () => {
    const specs: readonly HausChartSpec[] = [
      {
        kind: 'line',
        unit: '°C',
        series: [
          {
            id: 't',
            name: 'Temp',
            data: [
              { x: NOW - HOUR, y: 20 },
              { x: NOW, y: 22.5 },
            ],
          },
        ],
      },
      {
        kind: 'area',
        unit: '%',
        series: [
          {
            id: 'h',
            name: 'Humidity',
            data: [
              { x: NOW - 2 * HOUR, y: 45, min: 42, max: 48 },
              { x: NOW - HOUR, y: 50, min: 47, max: 53 },
              { x: NOW, y: 48, min: 45, max: 51 },
            ],
          },
        ],
      },
      {
        kind: 'bar',
        bar: {
          categories: ['Mon', 'Tue', 'Wed'],
          series: [
            { id: 'in', name: 'Import', values: [12, 9, 15] },
            { id: 'out', name: 'Export', values: [-3, -5, -2] },
          ],
        },
      },
      {
        kind: 'histogram',
        histogram: { values: [10, 12, 13, 14, 14, 15, 16, 18, 22, 25], showDensityCurve: true },
      },
      {
        kind: 'pie',
        circular: {
          items: [
            { id: 'a', label: 'A', value: 40 },
            { id: 'b', label: 'B', value: 60 },
          ],
        },
      },
      {
        kind: 'donut',
        circular: {
          items: [
            { id: 'a', label: 'HVAC', value: 620 },
            { id: 'b', label: 'Lights', value: 180 },
          ],
          centerLabel: 'Power',
        },
      },
      {
        kind: 'scatter',
        scatter: [
          {
            id: 's',
            name: 'Nodes',
            showTrendline: true,
            points: [
              { x: 1, y: 2 },
              { x: 2, y: 4.5 },
              { x: 3, y: 6.1 },
            ],
          },
        ],
      },
      {
        kind: 'bubble',
        scatter: [
          {
            id: 'b',
            name: 'Rooms',
            points: [
              { x: 18, y: 55, z: 300, label: 'Living' },
              { x: 22, y: 42, z: 120, label: 'Office' },
            ],
          },
        ],
      },
      {
        kind: 'radar',
        radar: {
          axes: ['Temp', 'Hum', 'CO2', 'Noise', 'Light'],
          max: 100,
          series: [{ id: 'r', name: 'Living', values: [80, 65, 90, 75, 85] }],
        },
      },
      {
        kind: 'boxplot',
        boxplot: [
          { id: 'living', label: 'Living', values: [18, 19, 20, 21, 22, 23, 28] },
          { id: 'bed', label: 'Bedroom', min: 17, q1: 18, median: 19, q3: 20, max: 21 },
        ],
      },
      {
        kind: 'waterfall',
        waterfall: [
          { id: 'solar', label: 'Solar', value: 14 },
          { id: 'hvac', label: 'HVAC', value: -8 },
          { id: 'net', label: 'Net', value: 6, kind: 'total' },
        ],
      },
      {
        kind: 'treemap',
        treemap: [
          { id: 'hvac', label: 'HVAC', value: 50 },
          { id: 'ev', label: 'EV', value: 30 },
          { id: 'lights', label: 'Lights', value: 20 },
        ],
      },
      {
        kind: 'timeline',
        timeline: {
          from: NOW - 2 * HOUR,
          to: NOW,
          rows: [
            {
              id: 'door',
              label: 'Door',
              segments: [
                { start: NOW - 2 * HOUR, end: NOW - HOUR, state: 'off', label: 'Closed' },
                { start: NOW - HOUR, end: NOW, state: 'on', label: 'Open' },
              ],
            },
          ],
        },
      },
      {
        kind: 'radial',
        radial: {
          layout: 'full',
          rings: [
            { id: 'a', label: 'Air', value: 88, max: 100, unit: '%' },
            { id: 'b', label: 'Humidity', value: 52, max: 100, unit: '%' },
          ],
        },
      },
      {
        kind: 'mixed',
        series: [
          {
            id: 'bars',
            name: 'kWh',
            type: 'bar',
            data: [
              { x: NOW - HOUR, y: 2.1 },
              { x: NOW, y: 3.4 },
            ],
          },
          {
            id: 'line',
            name: 'Temp',
            type: 'line',
            yAxis: 'right',
            data: [
              { x: NOW - HOUR, y: 20 },
              { x: NOW, y: 22 },
            ],
          },
        ],
      },
      {
        kind: 'sparkline',
        series: [
          {
            id: 'sp',
            name: 'CPU',
            data: [
              { x: 0, y: 12 },
              { x: 1, y: 40 },
              { x: 2, y: 28 },
            ],
          },
        ],
      },
    ];

    const canvas = createNativeCanvas(480, 220);

    for (const spec of specs) {
      const scene = buildChartScene(spec, {
        width: 480,
        height: 220,
        theme: darkHaus,
        activeIndex: 0,
      });
      expect(scene.empty).not.toBe(true);
      expect(scene.commands.length).toBeGreaterThan(0);
      expect(scene.hitTargets.length).toBeGreaterThan(0);

      // Verify hit-testing hits the first target's anchor
      const firstTarget = scene.hitTargets[0]!;
      const hitIdx = hitTestChartScene(
        scene,
        firstTarget.tooltip.anchorX,
        firstTarget.tooltip.anchorY,
      );
      expect(hitIdx).not.toBeNull();

      // Verify SVG serialization produces valid SVG
      const svg = serializeChartSceneToSvg(scene, { idPrefix: spec.kind });
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg.endsWith('</svg>')).toBe(true);

      // Verify Skia Canvas 2D paints non-empty RGBA pixels
      const painted = paintChartSceneToCanvas(canvas, scene, { dpr: 2 });
      expect(painted).toBe(true);
      const pixels = canvas.__readRgbaPixels();
      expect(pixels).not.toBeNull();
      let nonZeroAlpha = 0;
      for (let i = 3; i < (pixels?.pixels.length ?? 0); i += 4) {
        if (pixels!.pixels[i]! > 0) {
          nonZeroAlpha++;
          if (nonZeroAlpha > 50) break;
        }
      }
      expect(nonZeroAlpha).toBeGreaterThan(50);
    }

    // Extra math invariants: histogram bins, boxplot stats, treemap area conservation
    expect(
      computeHistogramBins({ values: [1, 2, 2, 3, 4, 5, 6, 6, 7] }).length,
    ).toBeGreaterThanOrEqual(4);
    const box = computeBoxPlotStats({ id: 'b', label: 'B', values: [10, 12, 13, 14, 15, 16, 40] });
    expect(box?.median).toBe(14);
    expect(box?.outliers).toEqual([40]);
    const tree = computeTreemapLayout(
      [
        { id: '1', label: 'One', value: 60 },
        { id: '2', label: 'Two', value: 40 },
      ],
      0,
      0,
      200,
      100,
    );
    const areaSum = tree.reduce((sum, r) => sum + r.width * r.height, 0);
    expect(areaSum).toBeCloseTo(20_000, 1);
  });
});
