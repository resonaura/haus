/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HassEntity } from '@haus/ha/types';

export interface HubEndpointCapabilityPayload {
  readonly id: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly supportedColorModes?: readonly string[];
}

export interface HubDevicePayload {
  readonly id: string;
  readonly name: string;
  readonly category?: string;
  readonly areaId?: string;
  readonly roomId?: string;
  readonly availability?: string;
  readonly endpoints?: readonly {
    readonly id: string;
    readonly name: string;
    readonly capabilities?: readonly HubEndpointCapabilityPayload[];
  }[];
}

export interface HubRoomPayload {
  readonly id: string;
  readonly name: string;
}

export interface HubScenePayload {
  readonly id: string;
  readonly name: string;
  readonly roomId?: string;
  readonly icon?: string;
}

export interface EndpointBinding {
  readonly deviceId: string;
  readonly endpointId: string;
  readonly capabilities: readonly string[];
  readonly friendlyName: string;
}

export const HUB_SERVICES = {
  light: { turn_on: {}, turn_off: {}, toggle: {} },
  switch: { turn_on: {}, turn_off: {}, toggle: {} },
  fan: { turn_on: {}, turn_off: {}, toggle: {}, set_percentage: {} },
  cover: { open_cover: {}, close_cover: {}, stop_cover: {}, set_cover_position: {} },
  lock: { lock: {}, unlock: {} },
  climate: { set_temperature: {}, set_hvac_mode: {}, turn_off: {} },
  button: { press: {} },
  scene: { turn_on: {}, apply: {} },
} as const;

export function mapEndpointEntityId(
  device: HubDevicePayload,
  epId: string,
  caps: readonly string[],
): string {
  const clean = epId.replace(/[^a-z0-9_]/gi, '_').toLowerCase();
  if (caps.includes('video') || device.category === 'cameras') {
    return device.id.startsWith('camera.') ? device.id : `camera.${clean}`;
  }
  if (caps.includes('light') || caps.includes('brightness') || device.category === 'lighting')
    return `light.${clean}`;
  if (caps.includes('climate') || caps.includes('thermostat') || device.category === 'climate')
    return `climate.${clean}`;
  if (caps.includes('lock')) return `lock.${clean}`;
  if (caps.includes('cover') || caps.includes('position')) return `cover.${clean}`;
  if (caps.includes('fan')) return `fan.${clean}`;
  if (caps.includes('button')) return `button.${clean}`;
  if (caps.includes('switch') || caps.includes('on_off')) return `switch.${clean}`;
  return `sensor.${clean}`;
}

export function projectEndpointState(
  entityId: string,
  friendlyName: string,
  epState: Record<string, unknown>,
  offline: boolean,
  nowIso: string,
  epCaps?: readonly HubEndpointCapabilityPayload[],
): HassEntity {
  const attrs: Record<string, unknown> = { friendly_name: friendlyName, ...epState };
  if (entityId.startsWith('light.') && epCaps?.length) {
    const capIds = epCaps.map((c) => c.id);
    const hasColor = capIds.some((id) =>
      ['color', 'color_hsv', 'hs_color', 'rgb_color', 'xy_color'].includes(id),
    );
    const hasTemp = capIds.includes('color_temp');
    const explicitModes = epCaps.flatMap((c) => c.supportedColorModes ?? []);
    attrs.supported_color_modes = explicitModes.length
      ? explicitModes
      : [
          ...(hasColor ? [capIds.includes('color_hsv') ? 'hs' : 'rgb'] : []),
          ...(hasTemp ? ['color_temp'] : []),
          ...(!hasColor && !hasTemp
            ? [capIds.includes('brightness') ? 'brightness' : 'onoff']
            : []),
        ];
    const tempCap = epCaps.find((c) => c.id === 'color_temp');
    if (typeof tempCap?.minimum === 'number') attrs.min_color_temp_kelvin = tempCap.minimum;
    if (typeof tempCap?.maximum === 'number') attrs.max_color_temp_kelvin = tempCap.maximum;
    const hsv = epState.color_hsv as { h?: unknown; s?: unknown } | undefined;
    if (hsv && typeof hsv === 'object' && typeof hsv.h === 'number' && typeof hsv.s === 'number') {
      attrs.hs_color = [hsv.h, hsv.s];
    }
  }
  const rawOn = epState.on ?? epState.power ?? epState.state;
  const stateStr = offline
    ? 'unavailable'
    : typeof rawOn === 'boolean'
      ? rawOn
        ? 'on'
        : 'off'
      : typeof rawOn === 'string'
        ? rawOn
        : typeof epState.value === 'number' || typeof epState.value === 'string'
          ? String(epState.value)
          : 'unknown';
  return {
    entity_id: entityId,
    state: stateStr,
    attributes: attrs,
    last_changed: nowIso,
    last_updated: nowIso,
  };
}

export function buildHubCommandBody(
  binding: EndpointBinding,
  domain: string,
  service: string,
  data: Record<string, unknown>,
): {
  endpointId: string;
  capability: string;
  command: string;
  parameters?: Record<string, unknown>;
} {
  const pickCap = (...preferred: string[]) =>
    preferred.find((cap) => binding.capabilities.includes(cap)) ??
    binding.capabilities[0] ??
    (domain === 'light' ? 'light' : 'on_off');

  if (service === 'set_cover_position' && typeof data.position === 'number') {
    return {
      endpointId: binding.endpointId,
      capability: pickCap('position', 'cover'),
      command: 'set_position',
      parameters: { position: data.position },
    };
  }
  if (service === 'open_cover' || service === 'close_cover' || service === 'stop_cover') {
    return {
      endpointId: binding.endpointId,
      capability: pickCap('cover', 'position'),
      command: service.replace('_cover', ''),
    };
  }
  if (service === 'lock' || service === 'unlock') {
    return { endpointId: binding.endpointId, capability: pickCap('lock'), command: service };
  }
  if (service === 'set_temperature' && typeof data.temperature === 'number') {
    return {
      endpointId: binding.endpointId,
      capability: pickCap('thermostat', 'climate', 'temperature'),
      command: 'set_temperature',
      parameters: { temperature: data.temperature },
    };
  }
  if (service === 'set_hvac_mode' && typeof data.hvac_mode === 'string') {
    return {
      endpointId: binding.endpointId,
      capability: pickCap('thermostat', 'climate'),
      command: 'set_mode',
      parameters: { mode: data.hvac_mode },
    };
  }
  if (service === 'set_percentage' && typeof data.percentage === 'number') {
    return {
      endpointId: binding.endpointId,
      capability: pickCap('fan', 'speed', 'level'),
      command: 'set_percentage',
      parameters: { percentage: data.percentage },
    };
  }
  if (service === 'press') {
    return { endpointId: binding.endpointId, capability: pickCap('button'), command: 'press' };
  }
  const parameters: Record<string, unknown> = {};
  if (typeof data.brightness_pct === 'number') parameters.brightness = data.brightness_pct;
  else if (typeof data.brightness === 'number')
    parameters.brightness = Math.round(data.brightness / 2.55);
  if (Array.isArray(data.rgb_color)) parameters.rgb = data.rgb_color;
  if (typeof data.color_temp_kelvin === 'number') parameters.kelvin = data.color_temp_kelvin;
  if (typeof data.effect === 'string') parameters.effect = data.effect;
  const command = service === 'turn_off' ? 'turn_off' : service === 'toggle' ? 'toggle' : 'turn_on';
  return {
    endpointId: binding.endpointId,
    capability: pickCap('on_off', 'light', 'switch'),
    command,
    ...(Object.keys(parameters).length ? { parameters } : {}),
  };
}
