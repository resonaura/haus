/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { numericState, type HistoryRow } from '@haus/core/transport';
import type { HassEntity } from '@haus/ha/types';
import type { HaHistorySample } from '@haus/ui/charts';
import { isRecord } from '../../../main/hub/types.js';

export function parseHistoryRows(value: unknown): HistoryRow[] {
  if (!Array.isArray(value)) return [];
  const rows: HistoryRow[] = [];
  for (const item of value) {
    if (isRecord(item)) rows.push(item as HistoryRow);
  }
  return rows;
}

export function demoHistorySamples(entity: HassEntity | undefined, days: 1 | 7): HaHistorySample[] {
  if (!entity) return [];
  const end = Date.now();
  const span = days * 86_400_000;
  const domain = entity.entity_id.split('.')[0] ?? 'sensor';
  const count = 24;

  if (domain === 'climate' || domain === 'water_heater') {
    const curTemp =
      typeof entity.attributes.current_temperature === 'number'
        ? entity.attributes.current_temperature
        : 21.5;
    const tgtTemp =
      typeof entity.attributes.temperature === 'number' ? entity.attributes.temperature : 22;
    return Array.from({ length: count }, (_, i) => {
      const t = end - span + Math.round((span * i) / (count - 1));
      const wave = Math.sin((i / (count - 1)) * Math.PI * 2.5) * 1.4;
      const target = i >= 6 && i <= 18 ? tgtTemp : tgtTemp - 2;
      const current = Number((curTemp + wave - (i < 6 ? 1 : 0)).toFixed(1));
      const action = current < target - 0.3 ? 'heating' : 'idle';
      return {
        at: t,
        state: entity.state === 'off' ? 'off' : 'heat',
        attributes: {
          current_temperature: current,
          temperature: target,
          hvac_action: action,
        },
      };
    });
  }

  if (
    domain === 'binary_sensor' ||
    domain === 'switch' ||
    domain === 'lock' ||
    domain === 'media_player'
  ) {
    const states =
      domain === 'lock'
        ? ['locked', 'locked', 'unlocked', 'locked', 'locked', 'unlocked', 'locked']
        : domain === 'media_player'
          ? ['idle', 'playing', 'paused', 'playing', 'idle', 'playing', 'idle']
          : ['off', 'on', 'off', 'off', 'on', 'off', entity.state === 'on' ? 'on' : 'off'];
    return states.map((state, i) => ({
      at: end - span + Math.round((span * i) / states.length),
      state,
    }));
  }

  const numeric = numericState(entity.state);
  const brightness =
    domain === 'light' && typeof entity.attributes.brightness === 'number'
      ? Math.round(entity.attributes.brightness / 2.55)
      : undefined;
  const base = numeric ?? brightness ?? 50;
  const spread = Math.max(1, Math.round(Math.abs(base) * 0.12));
  return Array.from({ length: count }, (_, i) => {
    const t = end - span + Math.round((span * i) / (count - 1));
    const offset =
      i === count - 1
        ? 0
        : Math.sin(i * 0.65) * (spread * 0.65) + Math.cos(i * 0.3) * (spread * 0.35);
    const val = Math.max(0, Number((base + offset).toFixed(1)));
    return domain === 'light'
      ? {
          at: t,
          state: val > 5 ? 'on' : 'off',
          attributes: { brightness: Math.round((val / 100) * 255) },
        }
      : { at: t, state: String(val) };
  });
}
