/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ChartTimelineRow } from '@kgx/charts';
import type { HaHistorySample } from '@haus/ui/charts';

export const FIXTURE_NOW = Date.UTC(2026, 11, 6, 18, 0, 0);
export const FIXTURE_HOUR = 3_600_000;

export const DENSE_TEMP_SERIES = Array.from({ length: 360 }, (_, i) => {
  const x = FIXTURE_NOW - (359 - i) * 4 * 60_000;
  const base = 21.0 + Math.sin(i / 22) * 2.2 + Math.cos(i / 8) * 0.4;
  const spike = i === 150 ? 2.4 : i === 270 ? -2.0 : 0;
  const y = Number((base + spike).toFixed(2));
  return { x, y, min: Number((y - 0.65).toFixed(2)), max: Number((y + 0.75).toFixed(2)) };
});

export const CLIMATE_HISTORY: readonly HaHistorySample[] = Array.from({ length: 24 }, (_, i) => {
  const at = FIXTURE_NOW - (23 - i) * FIXTURE_HOUR;
  const target = i >= 6 && i <= 20 ? 22 : 19.5;
  const current = Number((20.2 + Math.sin(i * 0.4) * 1.6 + (i > 11 ? 0.8 : -0.3)).toFixed(1));
  return {
    at,
    state: 'heat',
    attributes: {
      current_temperature: current,
      temperature: target,
      hvac_action: current < target - 0.2 ? 'heating' : 'idle',
    },
  };
});

export const TIMELINE_ROWS: readonly ChartTimelineRow[] = [
  {
    id: 'door',
    label: 'Door',
    segments: [
      {
        start: FIXTURE_NOW - 12 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 9 * FIXTURE_HOUR,
        state: 'off',
        label: 'Closed',
        color: 'rgba(142,142,147,0.28)',
      },
      {
        start: FIXTURE_NOW - 9 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 8 * FIXTURE_HOUR,
        state: 'on',
        label: 'Open',
        color: 'warning',
      },
      {
        start: FIXTURE_NOW - 8 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 4 * FIXTURE_HOUR,
        state: 'off',
        label: 'Closed',
        color: 'rgba(142,142,147,0.28)',
      },
      {
        start: FIXTURE_NOW - 4 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 3 * FIXTURE_HOUR,
        state: 'unavailable',
        label: 'Offline',
        unavailable: true,
      },
      {
        start: FIXTURE_NOW - 3 * FIXTURE_HOUR,
        end: FIXTURE_NOW,
        state: 'off',
        label: 'Closed',
        color: 'rgba(142,142,147,0.28)',
      },
    ],
  },
  {
    id: 'motion',
    label: 'Motion',
    segments: [
      {
        start: FIXTURE_NOW - 12 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 10 * FIXTURE_HOUR,
        state: 'off',
        label: 'Clear',
        color: 'rgba(142,142,147,0.28)',
      },
      {
        start: FIXTURE_NOW - 10 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 6 * FIXTURE_HOUR,
        state: 'on',
        label: 'Detected',
        color: 'info',
      },
      {
        start: FIXTURE_NOW - 6 * FIXTURE_HOUR,
        end: FIXTURE_NOW - 2 * FIXTURE_HOUR,
        state: 'off',
        label: 'Clear',
        color: 'rgba(142,142,147,0.28)',
      },
      {
        start: FIXTURE_NOW - 2 * FIXTURE_HOUR,
        end: FIXTURE_NOW,
        state: 'on',
        label: 'Detected',
        color: 'info',
      },
    ],
  },
];

export const LATENCY_SAMPLES = [
  12, 14, 15, 16, 17, 18, 18, 19, 20, 21, 22, 22, 23, 24, 24, 25, 26, 28, 30, 33, 38, 19, 21, 22,
  23, 20, 18,
];
