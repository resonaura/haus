/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  Theme,
  applyEntranceToScene,
  buildChartScene,
  buildLiveStreamSegments,
  interpolateChartScenes,
  oklch,
  paintChartSceneToCanvas,
  resolveChartTheme,
  resolveThemeCssVariables,
  rgba,
  serializeChartSceneToSvg,
} from '../../src/index.js';
import { createNativeCanvas } from '../../src/gpui/canvas/element.js';

const NOW = Date.UTC(2026, 11, 6, 18, 0, 0);

describe('Unified App Palette, Circular Spacing, Animations & Live Stream', () => {
  it('derives deduplicated app-wide palette for dark, light, and custom user themes', () => {
    const customTheme = Theme.create({
      id: 'cyber-mint',
      name: 'Cyber Mint',
      neutral: { hue: 195, chroma: 0.008 },
      accent: { mode: 'chromatic', hue: 168, chroma: 0.16 },
      dataPalette: {
        series: [{ hue: 168, chroma: 0.16 }, { hue: 292, chroma: 0.17 }, rgba(255, 120, 40, 1)],
        spectrum: {
          orange: { hue: 34, chroma: 0.19 },
        },
      },
    });

    const darkUi = customTheme.forAppearance('dark');
    const lightUi = customTheme.forAppearance('light');
    expect(darkUi.chartSeries().length).toBeGreaterThanOrEqual(8);
    expect(lightUi.chartSeries().length).toBeGreaterThanOrEqual(8);

    const darkChart = resolveChartTheme(darkUi);
    const lightChart = resolveChartTheme(lightUi);
    expect(darkChart.palette[0]).not.toBe(lightChart.palette[0]);
    // Explicit RGBA override is preserved consistently across modes
    expect(darkChart.palette[2]).toBe('rgb(255, 120, 40)');
    expect(lightChart.palette[2]).toBe('rgb(255, 120, 40)');
    // Mode-calibrated spectrum adapts lightness for dark vs light
    expect(darkChart.spectrum.orange).not.toBe(lightChart.spectrum.orange);

    // CSS variables automatically expose unified app chart & spectrum tokens
    const vars = resolveThemeCssVariables(customTheme, 'light');
    expect(vars['--haus-chart1']).toBeTruthy();
    expect(vars['--haus-chart8']).toBeTruthy();
    expect(vars['--haus-chart-grid']).toBeTruthy();
    expect(vars['--haus-hue-orange']).toBeTruthy();

    // Extended themes inherit and override dataPalette cleanly
    const extended = customTheme.extend({
      id: 'cyber-mint-v2',
      overrides: { dark: { chart1: oklch(0.76, 0.18, 320, 1) } },
    });
    expect(resolveChartTheme(extended.forAppearance('dark')).palette[0]).not.toBe(
      darkChart.palette[0],
    );
  });

  it('gives circular radial rings and donut slices generous spacing, inner clearance, and rounded corners', () => {
    const darkHaus = Theme.haus.forAppearance('dark');
    const lightHaus = Theme.haus.forAppearance('light');

    const radialScene = buildChartScene(
      {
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
      },
      { width: 320, height: 180, theme: darkHaus },
    );

    const arcs = radialScene.commands.filter((c) => c.kind === 'arc');
    expect(arcs.length).toBe(6); // 3 tracks + 3 value arcs
    const r0 = arcs[0]!.radius;
    const r1 = arcs[2]!.radius;
    const r2 = arcs[4]!.radius;
    const sw = arcs[0]!.strokeWidth;
    const gapBetweenRings = r0 - r1 - sw;
    const innerHoleRadius = r2 - sw / 2;
    const outerTopEdge = arcs[0]!.cy - (r0 + sw / 2);

    expect(gapBetweenRings).toBeGreaterThanOrEqual(5);
    expect(innerHoleRadius).toBeGreaterThanOrEqual(24);
    expect(outerTopEdge).toBeGreaterThanOrEqual(16);

    const donutScene = buildChartScene(
      {
        kind: 'donut',
        unit: 'W',
        circular: {
          unit: 'W',
          centerLabel: 'Load',
          showSliceLabels: true,
          items: [
            { id: 'hvac', label: 'HVAC', value: 840 },
            { id: 'lab', label: 'Lab', value: 310 },
            { id: 'kitchen', label: 'Kitchen', value: 420 },
            { id: 'lights', label: 'Lights', value: 190 },
          ],
        },
      },
      { width: 320, height: 180, theme: lightHaus },
    );
    const wedges = donutScene.commands.filter((c) => c.kind === 'wedge');
    expect(wedges.length).toBe(4);
    expect(wedges[0]!.cornerRadius).toBeGreaterThanOrEqual(5);
    // SVG serialization includes quadratic rounded wedge corners ('Q')
    const svg = serializeChartSceneToSvg(donutScene, { idPrefix: 'donut-rounded' });
    expect(svg).toContain('Q');
  });

  it('animates entrance reveals and smoothly morphs scenes across data and theme updates', () => {
    const darkHaus = Theme.haus.forAppearance('dark');
    const lightHaus = Theme.haus.forAppearance('light');

    const sceneA = buildChartScene(
      {
        kind: 'area',
        unit: '°C',
        series: [
          {
            id: 't',
            name: 'Temp',
            data: [
              { x: NOW - 3000, y: 19 },
              { x: NOW - 2000, y: 20 },
              { x: NOW - 1000, y: 21 },
              { x: NOW, y: 20.5 },
            ],
          },
        ],
      },
      { width: 420, height: 180, theme: darkHaus },
    );
    const sceneB = buildChartScene(
      {
        kind: 'area',
        unit: '°C',
        series: [
          {
            id: 't',
            name: 'Temp',
            data: [
              { x: NOW - 4000, y: 22 },
              { x: NOW - 3000, y: 24 },
              { x: NOW - 2000, y: 23.5 },
              { x: NOW - 1000, y: 25 },
              { x: NOW, y: 26.2 },
            ],
          },
        ],
      },
      { width: 420, height: 180, theme: lightHaus },
    );

    const entranceMid = applyEntranceToScene(sceneA, 'area', 0.45);
    const entranceClip = entranceMid.commands.find((c) => c.kind === 'clip-rect');
    expect(entranceClip).toBeDefined();
    expect(entranceClip!.width).toBeLessThan(sceneA.plot.width);
    expect(applyEntranceToScene(sceneA, 'area', 1)).toBe(sceneA);

    const morphMid = interpolateChartScenes(sceneA, sceneB, 0.5);
    expect(morphMid.commands.length).toBe(sceneB.commands.length);
    const canvas = createNativeCanvas(420, 180);
    expect(paintChartSceneToCanvas(canvas, morphMid, { dpr: 2 })).toBe(true);
    expect(interpolateChartScenes(sceneA, sceneB, 1)).toBe(sceneB);

    // Radial & bar entrance checks
    const barScene = buildChartScene(
      {
        kind: 'bar',
        bar: {
          categories: ['A', 'B', 'C'],
          series: [{ id: 's', name: 'S', values: [10, 20, 30] }],
        },
      },
      { width: 320, height: 160, theme: darkHaus },
    );
    const barMid = applyEntranceToScene(barScene, 'bar', 0.35);
    const origRect = barScene.commands.find((c) => c.kind === 'rect')!;
    const midRect = barMid.commands.find((c) => c.kind === 'rect')!;
    expect(midRect.height).toBeLessThan(origRect.height);
  });

  it('produces continuous sub-second live stream segments with smooth tip interpolation and gap breaks', () => {
    const samples = Array.from({ length: 12 }, (_, i) => ({
      time: NOW - (11 - i) * 1000,
      value: i === 5 ? null : 0.25 + (i % 4) * 0.15,
    }));

    const frameA = buildLiveStreamSegments(samples, NOW - 1250, 60_000, 240, 36, 0, 1, 7, 10_000);
    const frameB = buildLiveStreamSegments(samples, NOW - 1200, 60_000, 240, 36, 0, 1, 7, 10_000);

    expect(frameA.segments.length).toBe(2); // split cleanly by null gap
    expect(frameA.tip).not.toBeNull();
    expect(frameB.tip).not.toBeNull();
    // Advancing playhead by 50ms smoothly shifts segment X coordinates left without jumps
    const ax = frameA.segments[0]![0]!.x;
    const bx = frameB.segments[0]![0]!.x;
    expect(bx).toBeLessThan(ax);
    expect(ax - bx).toBeLessThan(1.5);
  });
});
