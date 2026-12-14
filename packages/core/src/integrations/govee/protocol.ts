/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Govee LAN/Cloud payload encoders and unified HausDevice projector.
 */

import type { DeviceCategory } from '../../device/category.js';
import type { HausDevice, HausEndpoint } from '../../device/types.js';
import type { Capability } from '../../types.js';
import type { GoveeSkuCapabilities } from './skus.js';

export type GoveeTransportKind = 'lan' | 'cloud' | 'ble';

export type GoveeCommand =
  | { readonly type: 'power'; readonly on: boolean; readonly channel?: number }
  | { readonly type: 'brightness'; readonly value: number }
  | { readonly type: 'rgb'; readonly r: number; readonly g: number; readonly b: number }
  | { readonly type: 'color_temp'; readonly kelvin: number }
  | {
      readonly type: 'segment_rgb';
      readonly segments: readonly number[];
      readonly r: number;
      readonly g: number;
      readonly b: number;
    }
  | {
      readonly type: 'segment_brightness';
      readonly segments: readonly number[];
      readonly value: number;
    }
  | { readonly type: 'scene'; readonly sceneId: number }
  | { readonly type: 'diy_scene'; readonly diyId: number }
  | { readonly type: 'snapshot'; readonly snapshotId: number }
  | { readonly type: 'music_mode'; readonly modeId: number; readonly sensitivity?: number }
  | { readonly type: 'appliance_mode'; readonly workMode: number; readonly modeValue?: number }
  | { readonly type: 'target_temp'; readonly celsius: number };

export interface GoveeDeviceRecord {
  readonly id: string;
  readonly mac: string;
  readonly sku: string;
  readonly name: string;
  readonly capabilities: GoveeSkuCapabilities;
  readonly lanIp?: string;
  readonly cloudDeviceId?: string;
  readonly transports: readonly GoveeTransportKind[];
  readonly state: Record<string, unknown>;
  readonly roomId?: string;
  readonly legacyIds: readonly string[];
  readonly updatedAt: number;
}

export function toGoveeCategory(caps: GoveeSkuCapabilities): DeviceCategory {
  if (caps.isLight) return 'lighting';
  if (caps.kind.startsWith('outlet_')) return 'power';
  if (caps.kind === 'sensor_leak' || caps.kind === 'sensor_contact') return 'safety_sensors';
  if (caps.kind === 'sensor_presence') return 'occupancy_sensors';
  if (caps.kind.startsWith('sensor_')) return 'environmental_sensors';
  if (['humidifier', 'dehumidifier', 'purifier', 'fan', 'heater', 'diffuser'].includes(caps.kind)) {
    return 'climate';
  }
  return 'appliances';
}

export function buildGoveeLanPayload(cmd: GoveeCommand): Record<string, unknown> | undefined {
  switch (cmd.type) {
    case 'power':
      if (cmd.channel && cmd.channel > 1) return undefined;
      return { msg: { cmd: 'turn', data: { value: cmd.on ? 1 : 0 } } };
    case 'brightness':
      return {
        msg: {
          cmd: 'brightness',
          data: { value: Math.max(1, Math.min(100, Math.round(cmd.value))) },
        },
      };
    case 'rgb':
      return {
        msg: {
          cmd: 'colorwc',
          data: {
            color: {
              r: Math.max(0, Math.min(255, Math.round(cmd.r))),
              g: Math.max(0, Math.min(255, Math.round(cmd.g))),
              b: Math.max(0, Math.min(255, Math.round(cmd.b))),
            },
            colorTemInKelvin: 0,
          },
        },
      };
    case 'color_temp':
      return {
        msg: {
          cmd: 'colorwc',
          data: {
            color: { r: 0, g: 0, b: 0 },
            colorTemInKelvin: Math.max(2000, Math.min(9000, Math.round(cmd.kelvin))),
          },
        },
      };
    default:
      return undefined;
  }
}

export function buildGoveeCloudCapability(cmd: GoveeCommand): {
  readonly type: string;
  readonly instance: string;
  readonly value: unknown;
} {
  switch (cmd.type) {
    case 'power':
      return {
        type: 'devices.capabilities.on_off',
        instance: cmd.channel && cmd.channel > 1 ? `powerSwitch_${cmd.channel}` : 'powerSwitch',
        value: cmd.on ? 1 : 0,
      };
    case 'brightness':
      return {
        type: 'devices.capabilities.range',
        instance: 'brightness',
        value: Math.max(1, Math.min(100, Math.round(cmd.value))),
      };
    case 'rgb':
      return {
        type: 'devices.capabilities.color_setting',
        instance: 'colorRgb',
        value: ((cmd.r & 0xff) << 16) | ((cmd.g & 0xff) << 8) | (cmd.b & 0xff),
      };
    case 'color_temp':
      return {
        type: 'devices.capabilities.color_setting',
        instance: 'colorTemperatureK',
        value: Math.max(2000, Math.min(9000, Math.round(cmd.kelvin))),
      };
    case 'segment_rgb':
      return {
        type: 'devices.capabilities.segment_color_setting',
        instance: 'segmentedColorRgb',
        value: {
          segment: [...cmd.segments],
          rgb: ((cmd.r & 0xff) << 16) | ((cmd.g & 0xff) << 8) | (cmd.b & 0xff),
        },
      };
    case 'segment_brightness':
      return {
        type: 'devices.capabilities.segment_color_setting',
        instance: 'segmentedBrightness',
        value: {
          segment: [...cmd.segments],
          brightness: Math.max(0, Math.min(100, Math.round(cmd.value))),
        },
      };
    case 'scene':
      return {
        type: 'devices.capabilities.dynamic_scene',
        instance: 'lightScene',
        value: cmd.sceneId,
      };
    case 'diy_scene':
      return { type: 'devices.capabilities.dynamic_scene', instance: 'diyScene', value: cmd.diyId };
    case 'snapshot':
      return {
        type: 'devices.capabilities.dynamic_scene',
        instance: 'snapshot',
        value: cmd.snapshotId,
      };
    case 'music_mode':
      return {
        type: 'devices.capabilities.music_setting',
        instance: 'musicMode',
        value: { musicMode: cmd.modeId, sensitivity: cmd.sensitivity ?? 50 },
      };
    case 'appliance_mode':
      return {
        type: 'devices.capabilities.work_mode',
        instance: 'workMode',
        value: {
          workMode: cmd.workMode,
          ...(cmd.modeValue !== undefined ? { modeValue: cmd.modeValue } : {}),
        },
      };
    case 'target_temp':
      return {
        type: 'devices.capabilities.temperature_setting',
        instance: 'targetTemperature',
        value: { temperature: cmd.celsius, unit: 'Celsius' },
      };
  }
}

export function projectGoveeDeviceToHaus(record: GoveeDeviceRecord): HausDevice {
  const caps: Capability[] = [];
  const c = record.capabilities;
  if (c.isLight) {
    caps.push({
      id: 'on_off',
      kind: 'on_off',
      readable: true,
      operations: ['turn_on', 'turn_off'],
    });
    if (c.supportsBrightness) {
      caps.push({
        id: 'brightness',
        kind: 'brightness',
        readable: true,
        operations: ['set_brightness'],
        minimum: 1,
        maximum: 100,
        step: 1,
      });
    }
    if (c.supportsRgb)
      caps.push({ id: 'color', kind: 'color', readable: true, operations: ['set_color'] });
    if (c.supportsColorTemp) {
      caps.push({
        id: 'color_temperature',
        kind: 'color_temperature',
        readable: true,
        operations: ['set_color_temperature'],
        minimum: c.minKelvin,
        maximum: c.maxKelvin,
      });
    }
    if (c.supportsScenes)
      caps.push({ id: 'scene', kind: 'enum', readable: true, operations: ['set'] });
    if (c.segmentCount > 0)
      caps.push({ id: 'segments', kind: 'json', readable: true, operations: ['set'] });
  } else if (c.kind.startsWith('outlet_')) {
    caps.push({
      id: 'on_off',
      kind: 'on_off',
      readable: true,
      operations: ['turn_on', 'turn_off'],
      deviceClass: 'outlet',
    });
  } else if (c.kind === 'sensor_thermo' || c.kind === 'sensor_probe') {
    caps.push({ id: 'temperature', kind: 'numeric', readable: true, operations: [], unit: '°C' });
    caps.push({ id: 'humidity', kind: 'numeric', readable: true, operations: [], unit: '%' });
  } else if (c.kind === 'sensor_leak') {
    caps.push({ id: 'leak', kind: 'binary', readable: true, operations: [] });
  } else if (c.kind === 'sensor_contact') {
    caps.push({ id: 'contact', kind: 'binary', readable: true, operations: [] });
  } else if (c.kind === 'sensor_presence') {
    caps.push({ id: 'motion', kind: 'binary', readable: true, operations: [] });
  } else if (c.kind === 'sensor_co2') {
    caps.push({ id: 'co2', kind: 'numeric', readable: true, operations: [], unit: 'ppm' });
  } else {
    caps.push({
      id: 'on_off',
      kind: 'on_off',
      readable: true,
      operations: ['turn_on', 'turn_off'],
    });
    caps.push({ id: 'work_mode', kind: 'enum', readable: true, operations: ['set'] });
  }

  const endpoints: HausEndpoint[] = [];
  for (let ch = 1; ch <= c.channels; ch += 1) {
    endpoints.push({
      id: c.channels === 1 ? `${record.id}:main` : `${record.id}:ch${ch}`,
      name: c.channels === 1 ? record.name : `${record.name} ${ch}`,
      capabilities: caps,
      readings: {},
    });
  }

  const proto = record.lanIp ? 'local_ip' : record.transports.includes('ble') ? 'ble' : 'virtual';
  return {
    id: record.id,
    stableKey: record.id,
    name: record.name,
    manufacturer: 'Govee',
    model: record.sku,
    serialNumber: record.mac,
    category: toGoveeCategory(c),
    ...(record.roomId ? { roomId: record.roomId } : {}),
    ...(record.lanIp ? { address: record.lanIp } : {}),
    source: { instanceId: 'govee', externalId: record.mac },
    sourceRefs: [
      { instanceId: 'govee', externalId: record.mac, protocol: 'vendor' },
      ...record.legacyIds.map((legacyId) => ({
        instanceId: 'govee-legacy',
        externalId: legacyId,
        protocol: 'vendor' as const,
      })),
    ],
    connectivity: {
      protocol: proto,
      ...(record.lanIp ? { address: record.lanIp } : {}),
    },
    availability: 'online',
    endpoints,
  };
}
