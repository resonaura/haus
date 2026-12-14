/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { IntegrationRuntimeType } from '../transport/integrations.js';

export const INTEGRATION_FAMILY_MAP = new Map<string, string>([
  ['tuya', 'tuya'],
  ['tuya-local', 'tuya'],
  ['localtuya', 'tuya'],
  ['tuya-rtsp-bridge', 'tuya'],
  ['govee', 'govee'],
  ['govee-light-local', 'govee'],
  ['govee-lan', 'govee'],
  ['govee-ble', 'govee'],
  ['homebridge-govee', 'govee'],
  ['govee2mqtt', 'govee'],
  ['xiaomi', 'xiaomi'],
  ['xiaomi-home', 'xiaomi'],
  ['xiaomi-miot', 'xiaomi'],
  ['xiaomi-miio', 'xiaomi'],
  ['xiaomi-ble', 'xiaomi'],
  ['sonoff', 'sonoff'],
  ['ewelink', 'sonoff'],
  ['meross', 'meross'],
  ['meross-lan', 'meross'],
  ['switchbot', 'switchbot'],
  ['switchbot-cloud', 'switchbot'],
  ['tplink', 'tplink'],
  ['tapo', 'tplink'],
  ['kasa', 'tplink'],
  ['midea', 'midea'],
  ['midea-ac-lan', 'midea'],
]);

export function formatRuntimeLabel(runtime?: IntegrationRuntimeType): string {
  switch (runtime) {
    case 'haus_native':
      return 'Haus Native';
    case 'embedded_native':
      return 'Haus Embedded Native';
    case 'declarative_v1':
      return 'Kitsune Lite Driver';
    case 'wasm':
      return 'Kitsune Lite WASM';
    case 'custom_integration':
      return 'Custom integration';
    case 'homebridge':
      return 'Homebridge plugin';
    case 'scrypted':
      return 'Scrypted plugin';
    case 'docker_app':
      return 'Docker app';
    case 'addon':
      return 'Add-on';
    case 'built_in':
      return 'Built-in integration';
    default:
      return 'Integration';
  }
}
