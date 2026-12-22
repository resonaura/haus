/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { HausAccessory } from './types.js';
import { binaryStateDescription } from './device-state.js';
import { lightStateDescription } from '../light-profile.js';
import { lightGroupDescription } from './room-devices.js';
import { knownScaleReading, isScaleReading } from './device-telemetry.js';
import { heaterModeLabel, isKettle, knownTemperature } from './water-heater.js';
import { formatTemperature } from './format-temperature.js';

export const titleCase = (text: string) =>
  text.replaceAll('_', ' ').replace(/\b\w/g, (s) => s.toUpperCase());
export const formatLastUsed = (timestamp: number) => {
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return 'Just now';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  if (elapsed < 172_800_000) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(
    new Date(timestamp),
  );
};
export function describeAccessory(a: HausAccessory): string {
  if (a.buttonController) {
    const buttons = [a.state, ...a.secondaryEntities].filter((item) =>
      item.entity_id.startsWith('event.'),
    );
    return `${buttons.length} controls${a.batteryLevel !== undefined ? '' : ' · Wireless remote'}`;
  }
  if (a.physicalHub)
    return 'Hub · ' + (a.availability === 'available' ? 'Ready' : 'Status unavailable');
  if (a.lightGroup) return lightGroupDescription(a);
  if (
    a.availability !== 'available' &&
    isScaleReading(a.state, { id: a.deviceId ?? '', name: a.name, model: a.model })
  ) {
    const reading = knownScaleReading(a.secondaryEntities, {
      id: a.deviceId ?? '',
      name: a.name,
      model: a.model,
    });
    if (reading) return `Last ${reading.state}${reading.attributes.unit_of_measurement ?? ''}`;
  }
  if (a.availability !== 'available') return titleCase(a.availability);
  if (a.category === 'network') {
    const all = [a.state, ...a.secondaryEntities];
    const hintOf = (item: HausAccessory['state']) =>
      String(item.attributes.haus_ha_entity_id ?? item.entity_id);
    const clients = all.find((item) => hintOf(item).endsWith('connected_clients'));
    const paused = all.find(
      (item) => item.entity_id.startsWith('switch.') && /(?:^|_)paused$/.test(hintOf(item)),
    );
    const firmware = all.find((item) => item.entity_id.startsWith('update.'));
    const statusLabel =
      paused?.state === 'on'
        ? 'Paused'
        : ['green', 'connected', 'online', 'on', 'home'].includes(a.state.state)
          ? a.state.state === 'home'
            ? 'Home'
            : 'Connected'
          : ['off', 'offline', 'not_home'].includes(a.state.state)
            ? a.state.state === 'not_home'
              ? 'Away'
              : 'Offline'
            : titleCase(a.state.state);
    const updating =
      firmware?.attributes.in_progress === true ||
      (typeof firmware?.attributes.in_progress === 'number' && firmware.attributes.in_progress > 0);
    const updateSuffix = updating
      ? ' · Updating…'
      : firmware?.state === 'on'
        ? ' · Update available'
        : '';
    if (clients && Number.isFinite(Number(clients.state))) {
      return `${statusLabel} · ${clients.state} clients${updateSuffix}`;
    }
    if (a.managementUrl) {
      try {
        const parsed = new URL(a.managementUrl);
        return `${statusLabel} · ${parsed.host}${updateSuffix}`;
      } catch {
        // fall through to statusLabel
      }
    }
    return `${statusLabel}${updateSuffix}`;
  }
  const s = a.state;
  const domain = s.entity_id.split('.')[0];
  if (domain === 'light') return lightStateDescription(s);
  if (domain === 'binary_sensor') {
    const activity = binaryStateDescription(s) ?? titleCase(s.state);
    const temperature = a.secondaryEntities.find(
      (item) =>
        item.entity_id.startsWith('sensor.') &&
        item.attributes.device_class === 'temperature' &&
        typeof item.attributes.unit_of_measurement === 'string' &&
        item.state.trim() !== '' &&
        Number.isFinite(Number(item.state)),
    );
    if (!temperature) return activity;
    const value = formatTemperature(
      temperature.state,
      temperature.attributes.suggested_display_precision,
    );
    return value === undefined
      ? activity
      : `${activity} · ${value}${temperature.attributes.unit_of_measurement}`;
  }
  if (domain === 'climate') {
    const temperature = formatTemperature(
      s.attributes.current_temperature ?? s.attributes.temperature,
      s.attributes.suggested_display_precision,
    );
    return `${temperature !== undefined ? `${temperature}° · ` : ''}${titleCase(s.state)}`;
  }
  if (domain === 'water_heater') {
    const temperature = knownTemperature(s.attributes.current_temperature);
    const activity =
      typeof s.attributes.activity === 'string'
        ? s.attributes.activity
        : heaterModeLabel(s.state, isKettle(a));
    const formatted = formatTemperature(temperature, s.attributes.suggested_display_precision);
    return `${formatted !== undefined ? `${formatted}° · ` : ''}${activity}`;
  }
  if (domain === 'media_player')
    return s.state === 'playing'
      ? String(s.attributes.media_title ?? 'Playing')
      : titleCase(s.state);
  if (domain === 'sensor') {
    // A record for programs, such as the last infrared code, says nothing to a person.
    if (/^[[{]/.test(s.state)) return 'Ready';
    const value =
      s.attributes.device_class === 'temperature'
        ? (formatTemperature(s.state, s.attributes.suggested_display_precision) ?? s.state)
        : s.state;
    return `${value}${s.attributes.unit_of_measurement ?? ''}`;
  }
  if (domain === 'button' || domain === 'input_button') {
    const timestamp = Date.parse(s.state);
    return Number.isFinite(timestamp)
      ? `Last pressed ${formatLastUsed(timestamp)}`
      : 'Ready to press';
  }
  if (domain === 'cover' && s.attributes.current_position != null)
    return `${s.attributes.current_position}% open`;
  return titleCase(s.state);
}
