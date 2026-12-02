/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  filterCameraRelatedControls,
  cameraSpotlightControl,
  friendlyEntityLabel,
  hsvToRgb,
  rgbToHsv,
  type CameraControl,
  type CameraControlIntent,
  type CameraSpotlightState,
} from '@haus/core/transport';
import { lightEffects, lightProfile, lightTemperature } from '../../light-profile.js';
import type { HassEntity } from '../types.js';
import { buildAction } from './action.js';
import { isCameraSpotlight } from '../device-relationships.js';

const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Provider metadata becomes one neutral control model for every Haus renderer. */
export function cameraControls(
  cameraId: string,
  cameraName: string,
  entities: readonly HassEntity[],
  operatingIds: ReadonlySet<string> = new Set(),
  canPerform?: (id: string, intent: CameraControlIntent, value?: unknown) => boolean,
  spotlight?: CameraSpotlightState,
): CameraControl[] {
  const primary = entities.find((entity) => entity.entity_id === cameraId);
  const fullName =
    typeof primary?.attributes.friendly_name === 'string'
      ? primary.attributes.friendly_name
      : cameraName;
  const items = filterCameraRelatedControls(cameraId, entities, operatingIds).map(
    (entity): CameraControl => {
      const id = entity.entity_id,
        attrs = entity.attributes,
        domain = id.split('.')[0];
      const unavailable =
        entity.state === 'unavailable' ||
        (entity.state === 'unknown' && domain !== 'button' && domain !== 'input_button');
      const disabled = unavailable || attrs.read_only === true;
      const base = {
        id,
        label: friendlyEntityLabel(entity, fullName),
        disabled,
        valueText: entity.state,
      };
      const can = (intent: CameraControlIntent, value?: unknown) => {
        if (disabled) return false;
        if (canPerform) return canPerform(id, intent, value);
        try {
          buildAction(entity, intent, value);
          return true;
        } catch {
          return false;
        }
      };
      if (domain === 'light') {
        const spotlight = isCameraSpotlight(entity);
        const profile = lightProfile(entity);
        const raw = attrs.rgb_color;
        const hs = attrs.hs_color;
        const rgb: [number, number, number] =
          Array.isArray(raw) && raw.length >= 3
            ? [
                Math.max(0, Math.min(255, finite(raw[0], 255))),
                Math.max(0, Math.min(255, finite(raw[1], 255))),
                Math.max(0, Math.min(255, finite(raw[2], 255))),
              ]
            : Array.isArray(hs) && hs.length >= 2
              ? hsvToRgb(finite(hs[0], 0), finite(hs[1], 0))
              : [255, 255, 255];
        const [hue, saturation] = rgbToHsv(...rgb);
        const minKelvin = finite(attrs.min_color_temp_kelvin, 2000);
        const maxKelvin = finite(attrs.max_color_temp_kelvin, 6500);
        const kelvin = lightTemperature(entity);
        return {
          ...base,
          ...(spotlight ? { role: 'spotlight' as const, label: 'Spotlight' } : {}),
          kind: 'light',
          checked: entity.state === 'on',
          canToggle: can('toggle'),
          brightness:
            profile.brightness && (disabled || can('brightness', 50))
              ? Math.round(Math.max(0, Math.min(255, finite(attrs.brightness, 0))) / 2.55)
              : undefined,
          rgb,
          hue,
          saturation,
          canColor: profile.color && (disabled || can('color', rgb)),
          canTemperature:
            profile.temperature &&
            maxKelvin > minKelvin &&
            (disabled || can('temperature', kelvin ?? minKelvin)),
          kelvin,
          minKelvin,
          maxKelvin,
          effects: lightEffects(entity).filter((effect) => disabled || can('effect', effect)),
          effect: typeof attrs.effect === 'string' ? attrs.effect : undefined,
        };
      }
      if (domain === 'number' || domain === 'input_number') {
        const min = finite(attrs.min, 0),
          max = finite(attrs.max, 100),
          step = finite(attrs.step, 1);
        const parsed = entity.state.trim() ? Number(entity.state) : NaN;
        const value = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : min;
        return {
          ...base,
          kind: 'number',
          value: Number.isFinite(parsed) ? value : undefined,
          min,
          max,
          step: step > 0 ? step : 1,
          unit: typeof attrs.unit_of_measurement === 'string' ? attrs.unit_of_measurement : '',
          disabled: disabled || !Number.isFinite(parsed) || max <= min || !can('value', value),
        };
      }
      if (domain === 'switch' || domain === 'input_boolean')
        return {
          ...base,
          kind: 'switch',
          checked: entity.state === 'on',
          disabled: !can('toggle'),
        };
      if (domain === 'button' || domain === 'input_button')
        return { ...base, kind: 'button', disabled: !can('press') };
      const options = Array.isArray(attrs.options)
        ? attrs.options.filter((v): v is string => typeof v === 'string')
        : [];
      if ((domain === 'select' || domain === 'input_select') && options.length)
        return {
          ...base,
          kind: 'select',
          options,
          disabled: disabled || !options.some((v) => can('select', v)),
        };
      return { ...base, kind: 'readonly' };
    },
  );
  // Prefer the normal Haus light command path when the bridge advertises the same endpoint.
  if (!spotlight || items.some((item) => item.role === 'spotlight')) return items;
  return [cameraSpotlightControl(spotlight), ...items.filter((item) => item.id !== spotlight.id)];
}
