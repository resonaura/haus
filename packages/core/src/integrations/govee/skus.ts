/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * SKU capability metadata informed by:
 * - Govee2MQTT (https://github.com/wez/govee2mqtt, MIT License, Copyright (c) Wez Furlong)
 * - Homebridge Govee (https://github.com/homebridge-plugins/homebridge-govee, MIT License, Copyright (c) Ben)
 */

export type GoveeDeviceKind =
  | 'light_bulb'
  | 'light_strip'
  | 'light_lamp'
  | 'light_panel'
  | 'light_outdoor'
  | 'light_backlight'
  | 'outlet_single'
  | 'outlet_double'
  | 'outlet_triple'
  | 'sensor_thermo'
  | 'sensor_probe'
  | 'sensor_leak'
  | 'sensor_contact'
  | 'sensor_presence'
  | 'sensor_co2'
  | 'sensor_monitor'
  | 'sensor_button'
  | 'humidifier'
  | 'dehumidifier'
  | 'purifier'
  | 'fan'
  | 'heater'
  | 'kettle'
  | 'diffuser'
  | 'ice_maker'
  | 'composter';

export interface GoveeSkuCapabilities {
  readonly sku: string;
  readonly kind: GoveeDeviceKind;
  readonly isLight: boolean;
  readonly source: 'govee2mqtt' | 'homebridge_govee';
  readonly channels: number;
  readonly supportsLan: boolean;
  readonly supportsCloud: boolean;
  readonly supportsBle: boolean;
  readonly bleOnly: boolean;
  readonly supportsBrightness: boolean;
  readonly supportsRgb: boolean;
  readonly supportsColorTemp: boolean;
  readonly minKelvin: number;
  readonly maxKelvin: number;
  readonly segmentCount: number;
  readonly supportsSegmentBrightness: boolean;
  readonly supportsScenes: boolean;
  readonly supportsDiy: boolean;
  readonly supportsMusicMode: boolean;
}

const RGBIC_SEGMENTS: Readonly<
  Record<string, { kind: GoveeDeviceKind; segments: number; lan: boolean }>
> = {
  H6006: { kind: 'light_bulb', segments: 0, lan: true },
  H6008: { kind: 'light_bulb', segments: 0, lan: true },
  H6009: { kind: 'light_bulb', segments: 0, lan: true },
  H6022: { kind: 'light_lamp', segments: 15, lan: true },
  H6052: { kind: 'light_lamp', segments: 0, lan: true },
  H6054: { kind: 'light_backlight', segments: 15, lan: true },
  H6056: { kind: 'light_backlight', segments: 10, lan: true },
  H605B: { kind: 'light_backlight', segments: 15, lan: true },
  H605C: { kind: 'light_backlight', segments: 15, lan: true },
  H6061: { kind: 'light_panel', segments: 15, lan: true },
  H6062: { kind: 'light_panel', segments: 12, lan: true },
  H6065: { kind: 'light_panel', segments: 15, lan: true },
  H6066: { kind: 'light_panel', segments: 15, lan: true },
  H6067: { kind: 'light_panel', segments: 15, lan: true },
  H6072: { kind: 'light_lamp', segments: 15, lan: true },
  H6076: { kind: 'light_lamp', segments: 14, lan: true },
  H6078: { kind: 'light_lamp', segments: 15, lan: true },
  H6079: { kind: 'light_lamp', segments: 15, lan: true },
  H607C: { kind: 'light_lamp', segments: 15, lan: true },
  H6099: { kind: 'light_backlight', segments: 15, lan: true },
  H6159: { kind: 'light_strip', segments: 0, lan: true },
  H615D: { kind: 'light_strip', segments: 0, lan: true },
  H6160: { kind: 'light_strip', segments: 0, lan: true },
  H6163: { kind: 'light_strip', segments: 0, lan: true },
  H618A: { kind: 'light_strip', segments: 15, lan: true },
  H618C: { kind: 'light_strip', segments: 15, lan: true },
  H618E: { kind: 'light_strip', segments: 15, lan: true },
  H618F: { kind: 'light_strip', segments: 15, lan: true },
  H619A: { kind: 'light_strip', segments: 15, lan: true },
  H619B: { kind: 'light_strip', segments: 15, lan: true },
  H619C: { kind: 'light_strip', segments: 15, lan: true },
  H619D: { kind: 'light_strip', segments: 15, lan: true },
  H619E: { kind: 'light_strip', segments: 15, lan: true },
  H619Z: { kind: 'light_strip', segments: 15, lan: true },
  H6199: { kind: 'light_backlight', segments: 15, lan: true },
  H61A0: { kind: 'light_strip', segments: 15, lan: true },
  H61A1: { kind: 'light_strip', segments: 15, lan: true },
  H61A2: { kind: 'light_strip', segments: 15, lan: true },
  H61B2: { kind: 'light_strip', segments: 15, lan: true },
  H6601: { kind: 'light_backlight', segments: 10, lan: true },
  H6602: { kind: 'light_backlight', segments: 10, lan: true },
  H7020: { kind: 'light_outdoor', segments: 15, lan: true },
  H7021: { kind: 'light_outdoor', segments: 15, lan: true },
  H7031: { kind: 'light_outdoor', segments: 15, lan: true },
  H7050: { kind: 'light_outdoor', segments: 15, lan: true },
  H7051: { kind: 'light_outdoor', segments: 15, lan: true },
  H705A: { kind: 'light_outdoor', segments: 15, lan: true },
  H705B: { kind: 'light_outdoor', segments: 15, lan: true },
  H705C: { kind: 'light_outdoor', segments: 15, lan: true },
  H7060: { kind: 'light_outdoor', segments: 15, lan: true },
  H7061: { kind: 'light_outdoor', segments: 15, lan: true },
  H706A: { kind: 'light_outdoor', segments: 15, lan: true },
  H706B: { kind: 'light_outdoor', segments: 15, lan: true },
  H706C: { kind: 'light_outdoor', segments: 15, lan: true },
};

const BLE_ONLY_LIGHTS = new Set(['H6102', 'H6138', 'H613A', 'H613B', 'H613C', 'H613D']);

/** Verified non-light SKU categories from homebridge-plugins/homebridge-govee (commit 1fea70f62d2c). */
export const HOMEBRIDGE_GOVEE_NON_LIGHT_GROUPS: Readonly<
  Record<
    Exclude<
      GoveeDeviceKind,
      | 'light_bulb'
      | 'light_strip'
      | 'light_lamp'
      | 'light_panel'
      | 'light_outdoor'
      | 'light_backlight'
    >,
    readonly string[]
  >
> = {
  outlet_single: ['H5001', 'H5080', 'H5081', 'H5083', 'H5085', 'H5086', 'H5901', 'H7014'],
  outlet_double: ['H5082', 'H5089'],
  outlet_triple: ['H5160', 'H5161'],
  sensor_thermo: [
    'B5178',
    'H5051',
    'H5052',
    'H5053',
    'H5055',
    'H5071',
    'H5072',
    'H5074',
    'H5075',
    'H5100',
    'H5101',
    'H5102',
    'H5103',
    'H5104',
    'H5105',
    'H5174',
    'H5177',
    'H5179',
  ],
  sensor_probe: ['H5181', 'H5182', 'H5184', 'H5185', 'H5191', 'H5192', 'H5194', 'H5196', 'H5198'],
  sensor_leak: ['H5054', 'H5058', 'H5059', 'H5830'],
  sensor_contact: ['H5023', 'H5123'],
  sensor_presence: ['H5127'],
  sensor_co2: ['H5140'],
  sensor_monitor: ['H5106'],
  sensor_button: ['H5122'],
  humidifier: ['H7140', 'H7141', 'H7142', 'H7143', 'H7145', 'H7146', 'H7147', 'H7148'],
  dehumidifier: ['H7150', 'H7151', 'H7152'],
  purifier: ['H7120', 'H7121', 'H7122', 'H7123', 'H7124', 'H7126', 'H7127', 'H7128'],
  fan: ['H1310', 'H1370', 'H7100', 'H7101', 'H7102', 'H7103', 'H7105', 'H7106'],
  heater: [
    'H7130',
    'H7131',
    'H7132',
    'H7133',
    'H7134',
    'H7135',
    'H7137',
    'H713A',
    'H713B',
    'H713C',
    'H713E',
  ],
  kettle: ['H7170', 'H7171', 'H7173', 'H7175', 'H717A'],
  diffuser: ['H7161', 'H7162'],
  ice_maker: ['H7172', 'H717D', 'H8102', 'H8120', 'H8121', 'H8122', 'H8131'],
  composter: ['H7184'],
};

const NON_LIGHT_LOOKUP = new Map<string, GoveeDeviceKind>();
for (const [kind, skus] of Object.entries(HOMEBRIDGE_GOVEE_NON_LIGHT_GROUPS)) {
  for (const sku of skus) {
    NON_LIGHT_LOOKUP.set(sku, kind as GoveeDeviceKind);
  }
}

export function normalizeGoveeSku(raw?: string): string {
  if (!raw) return '';
  const up = raw.trim().toUpperCase();
  const match = up.match(/\b([HRB][0-9A-Z]{3,5})\b/);
  return match?.[1] ?? up;
}

export function normalizeGoveeMac(raw?: string): string | undefined {
  if (!raw) return undefined;
  let s = raw
    .trim()
    .replace(/^homebridge:(?:homebridge-)?govee:/i, '')
    .replace(/^govee:/i, '')
    .replace(/^mqtt_/i, '')
    .replace(/^gv2mqtt[-_]?/i, '');
  // Strip trailing Haus MQTT discovery fingerprint hash (e.g. "0AA36074F4EEEF30-95f5d9ce05534fdd").
  const mqttSuffix = /^([0-9A-Fa-f]{12,16})-[0-9A-Fa-f]{16}$/.exec(s);
  if (mqttSuffix?.[1]) s = mqttSuffix[1];
  const cleaned = s.replace(/[:\-\s]/g, '').toUpperCase();
  return /^[0-9A-F]{12,16}$/.test(cleaned) ? cleaned : undefined;
}

export function canonicalGoveeDeviceId(rawMacOrId: string): string {
  const mac = normalizeGoveeMac(rawMacOrId);
  return mac ? `govee:${mac}` : `govee:${rawMacOrId.trim().toLowerCase()}`;
}

export function resolveGoveeSkuCapabilities(rawSku: string): GoveeSkuCapabilities {
  const sku = normalizeGoveeSku(rawSku);
  const nonLightKind = NON_LIGHT_LOOKUP.get(sku);
  if (nonLightKind) {
    const channels =
      nonLightKind === 'outlet_triple' ? 3 : nonLightKind === 'outlet_double' ? 2 : 1;
    const isBleSensor =
      nonLightKind === 'sensor_thermo' &&
      ['H5075', 'H5074', 'H5100', 'H5101', 'H5102'].includes(sku);
    return {
      sku,
      kind: nonLightKind,
      isLight: false,
      source: 'homebridge_govee',
      channels,
      supportsLan: false,
      supportsCloud: !isBleSensor,
      supportsBle: true,
      bleOnly: isBleSensor,
      supportsBrightness: false,
      supportsRgb: false,
      supportsColorTemp: false,
      minKelvin: 0,
      maxKelvin: 0,
      segmentCount: 0,
      supportsSegmentBrightness: false,
      supportsScenes: false,
      supportsDiy: false,
      supportsMusicMode: false,
    };
  }

  if (BLE_ONLY_LIGHTS.has(sku)) {
    return {
      sku,
      kind: 'light_strip',
      isLight: true,
      source: 'homebridge_govee',
      channels: 1,
      supportsLan: false,
      supportsCloud: false,
      supportsBle: true,
      bleOnly: true,
      supportsBrightness: true,
      supportsRgb: true,
      supportsColorTemp: false,
      minKelvin: 0,
      maxKelvin: 0,
      segmentCount: 0,
      supportsSegmentBrightness: false,
      supportsScenes: false,
      supportsDiy: false,
      supportsMusicMode: false,
    };
  }

  const light = RGBIC_SEGMENTS[sku];
  const segments = light?.segments ?? (sku.startsWith('H61') || sku.startsWith('H70') ? 15 : 0);
  return {
    sku,
    kind: light?.kind ?? (sku.startsWith('H70') ? 'light_outdoor' : 'light_bulb'),
    isLight: true,
    source: 'govee2mqtt',
    channels: 1,
    supportsLan: light?.lan ?? true,
    supportsCloud: true,
    supportsBle: true,
    bleOnly: false,
    supportsBrightness: true,
    supportsRgb: true,
    supportsColorTemp: true,
    minKelvin: 2000,
    maxKelvin: 9000,
    segmentCount: segments,
    supportsSegmentBrightness: segments > 0,
    supportsScenes: true,
    supportsDiy: segments > 0,
    supportsMusicMode: segments > 0,
  };
}
