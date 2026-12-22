/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { Theme } from '@kgx/ir';
import {
  buildHaHistoryChartSpec,
  buildHaStatisticsChartSpec,
  formatHaStateLabel,
  resolveHaEntityChartProfile,
} from '../../src/index.js';

const NOW = Date.UTC(2026, 11, 6, 18, 0, 0);
const HOUR = 3_600_000;

describe('Haus Charts Engine — Core, Decimation, Smoothing, Themes, HA & Renderers', () => {
  const darkHaus = Theme.default.forAppearance('dark');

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
});
