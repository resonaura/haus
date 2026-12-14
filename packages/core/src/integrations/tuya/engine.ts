/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Unified Tuya Data Point (DP) engine & OEM model resolver.
 * Informed by HA Core tuya, tuya-device-sharing-sdk (MIT), tuya-device-handlers (MIT),
 * and make-all/tuya-local (MIT). Never embeds Home Assistant client credentials in production.
 */

import { isPrivateIpv4 } from '../../pairing/index.js';

export type TuyaProtocolVersion = '3.1' | '3.2' | '3.3' | '3.4' | '3.5';
export type TuyaTransportKind = 'lan' | 'cloud';
export type TuyaAuthMode = 'development' | 'production';

export interface TuyaAuthorizationPolicy {
  readonly authorized: boolean;
  readonly mode: TuyaAuthMode;
  readonly providerKind: 'haus_production' | 'ha_core_development' | 'unconfigured';
  readonly status: 'AUTHORIZED' | 'DEV_AUTHORIZED' | 'AUTHORIZATION_REQUIRED';
  readonly commercialReleaseBlocker: boolean;
  readonly clientId?: string;
  readonly schema?: string;
  readonly warning?: string;
}

/**
 * Resolves Tuya Device Sharing authorization across separated development vs production providers.
 * - `production`: requires a HAUS-owned Client ID (blocks Home Assistant's client ID).
 * - `development`: permits local HA Core Device Sharing auth via owner-provided dev client config
 *   so protocol/driver/live-device development proceeds unblocked without shipping third-party credentials.
 */
export function resolveTuyaAuthProvider(env: {
  readonly mode?: TuyaAuthMode;
  readonly hausClientId?: string;
  readonly hausSchema?: string;
  readonly devClientId?: string;
  readonly devSchema?: string;
}): TuyaAuthorizationPolicy {
  const mode: TuyaAuthMode = env.mode ?? 'production';
  const hausId = env.hausClientId?.trim();
  const hausSchema = env.hausSchema?.trim() || 'haus';
  if (hausId && hausId !== 'HA_3y9q4ak7g4ephrvke') {
    return {
      authorized: true,
      mode,
      providerKind: 'haus_production',
      status: 'AUTHORIZED',
      commercialReleaseBlocker: false,
      clientId: hausId,
      schema: hausSchema,
    };
  }
  if (mode === 'development') {
    const devId = env.devClientId?.trim();
    const devSchema = env.devSchema?.trim() || 'haauthorize';
    if (devId) {
      return {
        authorized: true,
        mode: 'development',
        providerKind: 'ha_core_development',
        status: 'DEV_AUTHORIZED',
        commercialReleaseBlocker: true,
        clientId: devId,
        schema: devSchema,
        warning:
          'Using local HA Core development Tuya provider. Commercial release still requires HAUS-owned Client ID.',
      };
    }
  }
  return {
    authorized: false,
    mode,
    providerKind: 'unconfigured',
    status: 'AUTHORIZATION_REQUIRED',
    commercialReleaseBlocker: true,
    warning:
      'Production Tuya Device Sharing Cloud requires a HAUS-owned Client ID. Local Tuya LAN (v3.3/3.4/3.5) and development HA Core provider remain available.',
  };
}

/** Backward-compatible production authorization helper. */
export function resolveTuyaAuthorization(env: {
  readonly hausClientId?: string;
  readonly hausSchema?: string;
}): TuyaAuthorizationPolicy {
  return resolveTuyaAuthProvider({ ...env, mode: 'production' });
}

export interface TuyaOemProfile {
  readonly brand: string;
  readonly regions: readonly string[];
  readonly verifiedProductIds: readonly string[];
  readonly requiresModelCheck: true;
  readonly lanCapableCategories: readonly string[];
  readonly notes: string;
}

/**
 * Regional OEM brands known to ship Tuya-backed SKUs.
 * Compatibility is ALWAYS verified at the Product ID / DP level, never blindly assumed by brand.
 */
export const TUYA_OEM_BRAND_PROFILES: readonly TuyaOemProfile[] = [
  {
    brand: 'Globe Suite',
    regions: ['CA', 'US'],
    verifiedProductIds: ['globe_bulb_rgbw', 'globe_plug_50329'],
    requiresModelCheck: true,
    lanCapableCategories: ['dj', 'cz', 'kg'],
    notes: 'Check Product ID; Matter SKUs use native Matter instead.',
  },
  {
    brand: 'Geeni',
    regions: ['US', 'CA'],
    verifiedProductIds: ['geeni_spot_plug', 'geeni_prisma_bulb'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'dj', 'pc'],
    notes: 'Wi-Fi plugs and bulbs with Tuya MCU.',
  },
  {
    brand: 'Merkury Innovations',
    regions: ['US', 'CA'],
    verifiedProductIds: [
      'merkury_mi_bw210',
      'merkury_mi_ww210',
      'ggeue4usxzevml5p', // SW023 4-outlet Wi-Fi surge protector (cat: pc, LAN v3.4 live-verified)
      'csj3dt6jfabhbptr', // SS201 door/window contact sensor (cat: mcs, battery, cloud-only)
      'hepu0fueo4rmwfac', // CW048 camera (cat: sp, cloud)
    ],
    requiresModelCheck: true,
    lanCapableCategories: ['dj', 'cz', 'pc'],
    notes:
      'Not all retailer private-label SKUs use Tuya; live-verified SW023/SS201/CW048 PIDs included.',
  },
  {
    brand: 'Feit Electric',
    regions: ['US', 'CA'],
    verifiedProductIds: ['feit_om60_rgbw', 'feit_dimmer'],
    requiresModelCheck: true,
    lanCapableCategories: ['dj', 'kg'],
    notes: 'Verify generation; newer Matter bulbs bypass Tuya.',
  },
  {
    brand: 'NOMA iQ',
    regions: ['CA'],
    verifiedProductIds: ['noma_iq_plug_0528859'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'dj'],
    notes: 'Verify Product ID; only Tuya-platform SKUs supported.',
  },
  {
    brand: 'Arlec Grid Connect',
    regions: ['AU', 'NZ'],
    verifiedProductIds: ['grid_connect_pb89ha', 'grid_connect_gld110ha'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'pc', 'dj', 'kg', 'fs'],
    notes: 'Bunnings AU/NZ; verify specific SKU generation.',
  },
  {
    brand: 'Mirabella Genio',
    regions: ['AU', 'NZ'],
    verifiedProductIds: ['genio_i002340', 'genio_i002576'],
    requiresModelCheck: true,
    lanCapableCategories: ['dj', 'cz'],
    notes: 'Australian retail Wi-Fi lighting/plugs.',
  },
  {
    brand: 'Kogan SmarterHome',
    regions: ['AU', 'NZ'],
    verifiedProductIds: ['kogan_kasmp10'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'wk', 'kt'],
    notes: 'Check Product ID per appliance.',
  },
  {
    brand: 'BARDI',
    regions: ['ID'],
    verifiedProductIds: ['bardi_plug_16a', 'bardi_bulb_12w'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'dj', 'kg'],
    notes: 'Indonesian Tuya OEM; check Smart Life account binding.',
  },
  {
    brand: 'NOUS',
    regions: ['PL', 'DE', 'UA', 'EU'],
    verifiedProductIds: ['nous_a1t', 'nous_a1'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'kg'],
    notes: 'Tasmota SKUs use native MQTT instead of Tuya.',
  },
  {
    brand: 'Avatto',
    regions: ['PL', 'EU', 'UA'],
    verifiedProductIds: ['avatto_me81h', 'avatto_zwsm16'],
    requiresModelCheck: true,
    lanCapableCategories: ['wk', 'kg', 'cl'],
    notes: 'Zigbee SKUs require Zigbee coordinator on Mini/Hub.',
  },
  {
    brand: 'Gosund',
    regions: ['DE', 'PL', 'US', 'EU'],
    verifiedProductIds: ['gosund_ep2', 'gosund_sp111'],
    requiresModelCheck: true,
    lanCapableCategories: ['cz', 'pc'],
    notes: 'Wi-Fi energy-monitoring plugs.',
  },
  {
    brand: 'MOES',
    regions: ['EU', 'US', 'CN', 'BR'],
    verifiedProductIds: ['moes_bht002', 'moes_ms104'],
    requiresModelCheck: true,
    lanCapableCategories: ['wk', 'kg', 'cl'],
    notes: 'Verify Wi-Fi vs Zigbee variant.',
  },
];

export interface TuyaDpDescriptor {
  readonly dpId: number;
  readonly code: string;
  readonly capability: string;
  readonly valueType: 'bool' | 'int' | 'enum' | 'string' | 'json';
  readonly scale?: number;
  readonly min?: number;
  readonly max?: number;
}

export interface TuyaLanEligibility {
  readonly lanEligible: boolean;
  readonly reason: string;
}

/** Battery/sleepy sensors and gateway sub-devices cannot be reliably driven directly over LAN. */
export function evaluateTuyaLanEligibility(device: {
  readonly ip?: string;
  readonly localKey?: string;
  readonly subDevice?: boolean;
  readonly batteryPowered?: boolean;
  readonly protocolVersion?: TuyaProtocolVersion;
}): TuyaLanEligibility {
  if (device.subDevice) return { lanEligible: false, reason: 'behind_tuya_gateway_subdevice' };
  if (device.batteryPowered) return { lanEligible: false, reason: 'sleepy_battery_device' };
  if (!device.ip) return { lanEligible: false, reason: 'missing_local_ip' };
  if (!isPrivateIpv4(device.ip)) {
    return { lanEligible: false, reason: 'non_local_wan_ip_from_cloud' };
  }
  if (!device.localKey || device.localKey.length !== 16) {
    return { lanEligible: false, reason: 'missing_valid_16b_local_key' };
  }
  return { lanEligible: true, reason: `tuya_lan_v${device.protocolVersion ?? '3.3'}` };
}

export interface TuyaUnifiedDevice {
  readonly id: string;
  readonly productId: string;
  readonly category: string;
  readonly name: string;
  readonly ip?: string;
  readonly localKey?: string;
  readonly protocolVersion: TuyaProtocolVersion;
  readonly subDevice: boolean;
  readonly batteryPowered: boolean;
  readonly dps: Readonly<Record<string, unknown>>;
}

export interface TuyaLanPort {
  sendDps(
    ip: string,
    deviceId: string,
    localKey: string,
    version: TuyaProtocolVersion,
    dps: Readonly<Record<string, unknown>>,
  ): Promise<boolean>;
  queryDps(
    ip: string,
    deviceId: string,
    localKey: string,
    version: TuyaProtocolVersion,
  ): Promise<Readonly<Record<string, unknown>> | undefined>;
}

export interface TuyaCloudPort {
  sendCommands(
    deviceId: string,
    commands: ReadonlyArray<{ readonly code: string; readonly value: unknown }>,
  ): Promise<boolean>;
}

/** Standard HA Core / tuya-device-handlers DP mappings across core categories. */
const CATEGORY_DP_SCHEMA: Readonly<Record<string, readonly TuyaDpDescriptor[]>> = {
  cz: [
    { dpId: 1, code: 'switch_1', capability: 'on_off', valueType: 'bool' },
    { dpId: 18, code: 'cur_current', capability: 'current_ma', valueType: 'int', scale: 1 },
    { dpId: 19, code: 'cur_power', capability: 'power_w', valueType: 'int', scale: 10 },
    { dpId: 20, code: 'cur_voltage', capability: 'voltage_v', valueType: 'int', scale: 10 },
  ],
  pc: [
    { dpId: 1, code: 'switch_1', capability: 'on_off', valueType: 'bool' },
    { dpId: 2, code: 'switch_2', capability: 'on_off_2', valueType: 'bool' },
    { dpId: 3, code: 'switch_3', capability: 'on_off_3', valueType: 'bool' },
    { dpId: 4, code: 'switch_4', capability: 'on_off_4', valueType: 'bool' },
    { dpId: 7, code: 'switch_usb1', capability: 'usb_on_off', valueType: 'bool' },
  ],
  mcs: [
    { dpId: 1, code: 'doorcontact_state', capability: 'contact', valueType: 'bool' },
    {
      dpId: 2,
      code: 'battery_percentage',
      capability: 'battery',
      valueType: 'int',
      min: 0,
      max: 100,
    },
  ],
  dj: [
    { dpId: 20, code: 'switch_led', capability: 'on_off', valueType: 'bool' },
    { dpId: 21, code: 'work_mode', capability: 'mode', valueType: 'enum' },
    {
      dpId: 22,
      code: 'bright_value_v2',
      capability: 'brightness',
      valueType: 'int',
      min: 10,
      max: 1000,
    },
    {
      dpId: 23,
      code: 'temp_value_v2',
      capability: 'color_temperature',
      valueType: 'int',
      min: 0,
      max: 1000,
    },
    { dpId: 24, code: 'colour_data_v2', capability: 'color', valueType: 'json' },
  ],
  wk: [
    { dpId: 1, code: 'switch', capability: 'on_off', valueType: 'bool' },
    { dpId: 2, code: 'temp_set', capability: 'target_temperature', valueType: 'int', scale: 10 },
    { dpId: 3, code: 'temp_current', capability: 'temperature', valueType: 'int', scale: 10 },
    { dpId: 4, code: 'mode', capability: 'climate_mode', valueType: 'enum' },
  ],
  cl: [
    { dpId: 1, code: 'control', capability: 'cover_command', valueType: 'enum' },
    {
      dpId: 2,
      code: 'percent_control',
      capability: 'cover_position',
      valueType: 'int',
      min: 0,
      max: 100,
    },
  ],
};

/** Unified Tuya DP Engine bridging LAN v3.3/3.4/3.5 and Cloud Device Sharing under one integration. */
export class TuyaDataPointEngine {
  private readonly devices = new Map<string, TuyaUnifiedDevice>();

  constructor(
    private readonly ports: {
      readonly lan?: TuyaLanPort;
      readonly cloud?: TuyaCloudPort;
    } = {},
  ) {}

  registerDevice(dev: TuyaUnifiedDevice): void {
    this.devices.set(dev.id, dev);
  }

  /** Applies an asynchronous Tuya Device Sharing MQTT status update to the unified device state. */
  applyMqttStatusEvent(
    deviceId: string,
    statusUpdates: ReadonlyArray<{ readonly code: string; readonly value: unknown }>,
  ): Readonly<Record<string, unknown>> | undefined {
    const dev = this.devices.get(deviceId);
    if (!dev) return undefined;
    const merged: Record<string, unknown> = { ...dev.dps };
    for (const item of statusUpdates) {
      merged[item.code] = item.value;
    }
    const next: TuyaUnifiedDevice = { ...dev, dps: merged };
    this.devices.set(deviceId, next);
    return this.normalizeReadings(next);
  }

  getSchema(category: string): readonly TuyaDpDescriptor[] {
    return CATEGORY_DP_SCHEMA[category.toLowerCase()] ?? CATEGORY_DP_SCHEMA.cz!;
  }

  normalizeReadings(dev: TuyaUnifiedDevice): Record<string, unknown> {
    const schema = this.getSchema(dev.category);
    const out: Record<string, unknown> = {};
    for (const desc of schema) {
      const raw = dev.dps[String(desc.dpId)] ?? dev.dps[desc.code];
      if (raw === undefined) continue;
      if (desc.valueType === 'int' && typeof raw === 'number' && desc.scale && desc.scale > 1) {
        out[desc.capability] = raw / desc.scale;
      } else {
        out[desc.capability] = raw;
      }
    }
    return out;
  }

  /** Local-first DP dispatch for eligible Wi-Fi LAN devices, falling back cleanly to Cloud Sharing API. */
  async setCapability(
    deviceId: string,
    capability: string,
    value: unknown,
  ): Promise<{
    readonly ok: boolean;
    readonly transport?: TuyaTransportKind;
    readonly error?: string;
  }> {
    const dev = this.devices.get(deviceId);
    if (!dev) return { ok: false, error: 'device_not_found' };
    const desc = this.getSchema(dev.category).find((d) => d.capability === capability);
    if (!desc) return { ok: false, error: 'unsupported_capability' };

    const encodedVal =
      desc.valueType === 'int' && typeof value === 'number' && desc.scale && desc.scale > 1
        ? Math.round(value * desc.scale)
        : value;

    const eligibility = evaluateTuyaLanEligibility(dev);
    if (eligibility.lanEligible && this.ports.lan && dev.ip && dev.localKey) {
      const sent = await this.ports.lan.sendDps(dev.ip, dev.id, dev.localKey, dev.protocolVersion, {
        [String(desc.dpId)]: encodedVal,
      });
      if (sent) return { ok: true, transport: 'lan' };
    }

    if (this.ports.cloud) {
      const ok = await this.ports.cloud.sendCommands(dev.id, [
        { code: desc.code, value: encodedVal },
      ]);
      if (ok) return { ok: true, transport: 'cloud' };
      return { ok: false, transport: 'cloud', error: 'tuya_cloud_command_failed' };
    }

    return { ok: false, error: eligibility.lanEligible ? 'no_transport_port' : eligibility.reason };
  }
}
