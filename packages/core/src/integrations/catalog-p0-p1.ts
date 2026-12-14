/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { LogicalIntegrationSpec } from './schema.js';
import { GLOBAL_INTEGRATIONS_P0_GOVEE_TUYA } from './catalog-p0-govee-tuya.js';
import { GLOBAL_INTEGRATIONS_P0_XIAOMI_LAN } from './catalog-p0-xiaomi-lan.js';
import { GLOBAL_INTEGRATIONS_P0_P1_LOCAL } from './catalog-p0-p1-local.js';
import { GLOBAL_INTEGRATIONS_P1_EXTENDED } from './catalog-p1-extended.js';

export const GLOBAL_INTEGRATIONS_P0_P1: readonly LogicalIntegrationSpec[] = [
  ...GLOBAL_INTEGRATIONS_P0_GOVEE_TUYA,
  ...GLOBAL_INTEGRATIONS_P0_XIAOMI_LAN,
  ...GLOBAL_INTEGRATIONS_P0_P1_LOCAL,
  ...GLOBAL_INTEGRATIONS_P1_EXTENDED,
];
