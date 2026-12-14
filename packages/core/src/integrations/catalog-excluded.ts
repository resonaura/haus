/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ExcludedCandidateSpec } from './schema.js';

/** Candidates from global research audited & excluded per Phase 76 §1 (never shown in supported user catalog). */
export const EXCLUDED_CANDIDATES: readonly ExcludedCandidateSpec[] = [
  {
    id: 'delta_dore',
    name: 'Delta Dore Tydom',
    regions: ['FR'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason:
      'No Home Assistant Core or HACS default integration found (only external MQTT daemon tydom2mqtt).',
  },
  {
    id: 'futurehome',
    name: 'Futurehome',
    regions: ['NO'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No Home Assistant Core or HACS default integration.',
  },
  {
    id: 'ratoc',
    name: 'RATOC Systems IR',
    regions: ['JP'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No Home Assistant Core or HACS integration found.',
  },
  {
    id: 'linkjapan',
    name: 'LinkJapan eRemote',
    regions: ['JP'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No Home Assistant Core or HACS integration found.',
  },
  {
    id: 'huawei_smart_home',
    name: 'Huawei Smart Home (HiLink)',
    regions: ['CN'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason:
      'HACS lists Huawei routers and solar inverters only; no universal HiLink smart-home HA integration.',
  },
  {
    id: 'taiwan_intelligent_home',
    name: 'Taiwan Intelligent Home (Sampo/FamilyAsyst)',
    regions: ['TW'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No Home Assistant Core or HACS integration.',
  },
  {
    id: 'smarteefi',
    name: 'Smarteefi',
    regions: ['IN'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No Home Assistant Core or HACS integration.',
  },
  {
    id: 'qubo',
    name: 'Qubo',
    regions: ['IN'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'Unverified/unlicensed community repos without confirmed protocol/license clearance.',
  },
  {
    id: 'noma_iq',
    name: 'NOMA iQ (Standalone)',
    regions: ['CA'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No standalone HA Core or HACS integration.',
    oemNote: 'Individual models verified as Tuya OEM may work under canonical tuya via Product ID.',
  },
  {
    id: 'merkury',
    name: 'Merkury Smart (Standalone)',
    regions: ['US', 'CA'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No standalone HA Core or HACS integration.',
    oemNote: 'Individual Tuya-backed SKUs are evaluated per Product ID under tuya.',
  },
  {
    id: 'tadiran',
    name: 'Tadiran AC',
    regions: ['IL'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No Home Assistant Core or HACS integration.',
  },
  {
    id: 'positivo',
    name: 'Positivo Casa Inteligente (Standalone)',
    regions: ['BR'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No standalone HA Core or HACS integration.',
    oemNote: 'Verify individual SKUs under tuya Product ID.',
  },
  {
    id: 'intelbras_izy',
    name: 'Intelbras Izy (Standalone)',
    regions: ['BR'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'Intelbras HACS repos cover DVR/solar/alarm panels only, not Izy Wi-Fi smart plugs.',
    oemNote: 'Verify individual SKUs under tuya Product ID.',
  },
  {
    id: 'steren',
    name: 'Steren Home',
    regions: ['MX'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No standalone HA Core or HACS integration.',
    oemNote: 'Verify individual SKUs under tuya Product ID.',
  },
  {
    id: 'lloyds',
    name: "Lloyd's Smart",
    regions: ['MX'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No standalone HA Core or HACS integration.',
    oemNote: 'Verify individual SKUs under tuya Product ID.',
  },
  {
    id: 'truex',
    name: 'TrueX',
    regions: ['TH'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason: 'No standalone HA Core or HACS integration.',
  },
  {
    id: 'ajax_power',
    name: 'Ajax Switches/Plugs/Relays',
    regions: ['UA', 'PL'],
    status: 'NO_UPSTREAM_INTEGRATION',
    reason:
      'HA Core SIA supports alarm events only; no open official HA Core/HACS API for Ajax power control.',
  },
];
