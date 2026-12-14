/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  COUNTRY_CATALOG,
  EXCLUDED_CANDIDATES,
  EXCLUDED_TARGET_MARKETS,
  REGIONAL_FIRMWARE_PROFILES,
  UNIFIED_INTEGRATION_CATALOG,
  XIAOMI_REGIONAL_ENDPOINTS,
  getCatalogInventorySummary,
} from '../../../packages/core/dist/integrations/index.js';

interface DriverBitDef {
  readonly flag: string;
  readonly id: string;
  readonly bit: number;
  readonly udpPort: number;
  readonly tcpPort: number;
}

const EMBEDDED_DRIVERS: readonly DriverBitDef[] = [
  { flag: 'HAUS_DRV_GOVEE', id: 'govee', bit: 0, udpPort: 4001, tcpPort: 0 },
  { flag: 'HAUS_DRV_TUYA_LAN', id: 'tuya', bit: 1, udpPort: 6666, tcpPort: 6668 },
  { flag: 'HAUS_DRV_TPLINK', id: 'tplink', bit: 2, udpPort: 9999, tcpPort: 9999 },
  { flag: 'HAUS_DRV_SONOFF', id: 'sonoff', bit: 3, udpPort: 5353, tcpPort: 8081 },
  { flag: 'HAUS_DRV_WIZ', id: 'wiz', bit: 4, udpPort: 38899, tcpPort: 0 },
  { flag: 'HAUS_DRV_YEELIGHT', id: 'yeelight', bit: 5, udpPort: 1982, tcpPort: 55443 },
  { flag: 'HAUS_DRV_LIFX', id: 'lifx', bit: 6, udpPort: 56700, tcpPort: 0 },
  { flag: 'HAUS_DRV_BROADLINK', id: 'broadlink', bit: 7, udpPort: 80, tcpPort: 0 },
  { flag: 'HAUS_DRV_HOMEWIZARD', id: 'homewizard', bit: 8, udpPort: 5353, tcpPort: 80 },
  { flag: 'HAUS_DRV_BLEBOX', id: 'blebox', bit: 9, udpPort: 5353, tcpPort: 80 },
  { flag: 'HAUS_DRV_ECHONET', id: 'echonetlite', bit: 10, udpPort: 3610, tcpPort: 0 },
  { flag: 'HAUS_DRV_XIAOMI', id: 'xiaomi', bit: 11, udpPort: 54321, tcpPort: 0 },
];

function validateCatalog(): void {
  const forbiddenMarkets = new Set<string>(EXCLUDED_TARGET_MARKETS);
  const seen = new Set<string>();
  const excludedIds = new Set(EXCLUDED_CANDIDATES.map((c) => c.id));
  for (const item of UNIFIED_INTEGRATION_CATALOG) {
    if (seen.has(item.id)) throw new Error(`Duplicate integration id: ${item.id}`);
    seen.add(item.id);
    if (excludedIds.has(item.id)) {
      throw new Error(`Excluded candidate leaked into catalog: ${item.id}`);
    }
    if (item.status.includes('NO_UPSTREAM_INTEGRATION')) {
      throw new Error(`NO_UPSTREAM_INTEGRATION forbidden in active catalog: ${item.id}`);
    }
    if (item.upstream.length === 0) {
      throw new Error(`Missing upstream provenance: ${item.id}`);
    }
    if (item.providers.length === 0) {
      throw new Error(`Missing provider specs: ${item.id}`);
    }
    for (const region of item.regions) {
      if (forbiddenMarkets.has(region.toUpperCase())) {
        throw new Error(`Forbidden market ${region} present in integration ${item.id}`);
      }
    }
  }
  for (const cand of EXCLUDED_CANDIDATES) {
    for (const region of cand.regions) {
      if (forbiddenMarkets.has(region.toUpperCase())) {
        throw new Error(`Forbidden market ${region} present in excluded candidate ${cand.id}`);
      }
    }
  }
  if ('ru' in XIAOMI_REGIONAL_ENDPOINTS) {
    throw new Error('Forbidden regional cloud endpoint ru in XIAOMI_REGIONAL_ENDPOINTS');
  }
  const flowFile = readFileSync(
    resolve(import.meta.dirname, '../../../packages/core/src/commissioning/flow-multistep.ts'),
    'utf8',
  );
  if (/value:\s*'ru'|Russia\s*\(ru\)/i.test(flowFile)) {
    throw new Error('Forbidden RU regional server option present in flow-multistep.ts');
  }

  const profileIds = new Set<string>();
  const driverFlags = new Set(EMBEDDED_DRIVERS.map((d) => d.flag));
  for (const profile of REGIONAL_FIRMWARE_PROFILES) {
    if (profileIds.has(profile.id)) throw new Error(`Duplicate profile: ${profile.id}`);
    profileIds.add(profile.id);
    if (profile.bleEnabled) {
      throw new Error(`Nano profile ${profile.id} violates §25 NO-Bluetooth invariant`);
    }
    for (const country of profile.countries) {
      if (forbiddenMarkets.has(country.toUpperCase())) {
        throw new Error(`Forbidden market ${country} present in firmware profile ${profile.id}`);
      }
    }
    for (const id of profile.drivers) {
      const spec = UNIFIED_INTEGRATION_CATALOG.find((x) => x.id === id);
      if (!spec) throw new Error(`Profile ${profile.id} references unknown driver ${id}`);
      const hasNonBle = spec.providers.some(
        (p) => (p.kind === 'embedded_native' || p.kind === 'declarative_v1') && !p.requiresBle,
      );
      if (!hasNonBle) {
        throw new Error(`Profile ${profile.id} driver ${id} lacks non-BLE embedded provider`);
      }
    }
    for (const flag of profile.driverFlags) {
      if (!driverFlags.has(flag)) {
        throw new Error(`Profile ${profile.id} references unknown compile flag ${flag}`);
      }
    }
  }

  const countryCodes = new Set<string>();
  for (const country of COUNTRY_CATALOG) {
    if (forbiddenMarkets.has(country.code.toUpperCase())) {
      throw new Error(`Forbidden market ${country.code} present in COUNTRY_CATALOG`);
    }
    if (countryCodes.has(country.code)) throw new Error(`Duplicate country: ${country.code}`);
    countryCodes.add(country.code);
    if (country.confidence === 'no_data') {
      throw new Error(
        `no_data placeholder market ${country.code} must not appear in COUNTRY_CATALOG`,
      );
    }
    if (!profileIds.has(country.regionProfileId)) {
      throw new Error(
        `Country ${country.code} references unknown profile ${country.regionProfileId}`,
      );
    }
    if (country.rankedIntegrations.length > 20) {
      throw new Error(`Country ${country.code} exceeds 20 ranked candidates`);
    }
    for (const id of country.rankedIntegrations) {
      if (!seen.has(id)) {
        throw new Error(`Country ${country.code} references unknown integration ${id}`);
      }
    }
  }
}

function generateDriversHeader(): string {
  const lines: string[] = [
    '/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */',
    '/* Auto-generated by firmware/nano/tools/catalog-gen.ts from packages/core/src/integrations. */',
    '#pragma once',
    '#include <stdint.h>',
    '',
    '/* Compile-time driver bitmasks (zero JSON or unused drivers stored on WROOM). */',
  ];
  for (const d of EMBEDDED_DRIVERS) {
    lines.push(`#define ${d.flag}_BIT (1u << ${d.bit}u)`);
  }
  lines.push('');
  lines.push('/* Declared Nano regional profile bitmasks (all NO-Bluetooth per §25). */');
  for (const profile of REGIONAL_FIRMWARE_PROFILES) {
    const macro = `HAUS_REGION_MASK_${profile.id.toUpperCase()}`;
    const expr = profile.driverFlags.map((f) => `${f}_BIT`).join(' | ');
    lines.push(`#define ${macro} (${expr || '0u'})`);
  }
  lines.push('');
  lines.push('/* Active driver bitmask compiled into this binary. */');
  const activeParts = EMBEDDED_DRIVERS.map((d) => `(defined(${d.flag}) ? ${d.flag}_BIT : 0u)`);
  lines.push('#if 0');
  lines.push('/* Reference mask expression expanded below via #ifdef guards for strict C11 */');
  lines.push(`/* ${activeParts.join(' | ')} */`);
  lines.push('#endif');
  for (const d of EMBEDDED_DRIVERS) {
    lines.push(`#if defined(${d.flag}) || defined(HAUS_DRV_ALL)`);
    lines.push(`#define ${d.flag}_ACTIVE ${d.flag}_BIT`);
    lines.push('#else');
    lines.push(`#define ${d.flag}_ACTIVE 0u`);
    lines.push('#endif');
  }
  lines.push(
    `#define HAUS_COMPILED_DRIVER_MASK (${EMBEDDED_DRIVERS.map((d) => `${d.flag}_ACTIVE`).join(' | ')})`,
  );
  lines.push('');
  lines.push('typedef struct {');
  lines.push('  uint32_t bit;');
  lines.push('  uint16_t udp_port;');
  lines.push('  uint16_t tcp_port;');
  lines.push('  const char *id;');
  lines.push('} haus_driver_desc_t;');
  lines.push('');
  lines.push('static const haus_driver_desc_t HAUS_COMPILED_DRIVERS[] = {');
  for (const d of EMBEDDED_DRIVERS) {
    lines.push(`#if defined(${d.flag}) || defined(HAUS_DRV_ALL)`);
    lines.push(`  { ${d.flag}_BIT, ${d.udpPort}u, ${d.tcpPort}u, "${d.id}" },`);
    lines.push('#endif');
  }
  lines.push('  { 0u, 0u, 0u, 0 }');
  lines.push('};');
  lines.push('');
  return lines.join('\n');
}

function generateInventoryJsonl(): string {
  const summary = getCatalogInventorySummary();
  const lines: string[] = [
    JSON.stringify({ type: 'summary', schemaVersion: 1, ...summary }),
    ...REGIONAL_FIRMWARE_PROFILES.map((p) =>
      JSON.stringify({
        type: 'regional_profile',
        id: p.id,
        name: p.name,
        countries: p.countries,
        bleEnabled: p.bleEnabled,
        drivers: p.drivers,
        driverFlags: p.driverFlags,
      }),
    ),
    ...UNIFIED_INTEGRATION_CATALOG.map((item) =>
      JSON.stringify({
        type: 'integration',
        id: item.id,
        name: item.name,
        tier: item.tier,
        status: item.status,
        localDependency: item.localDependency,
        matterOverlap: item.matterOverlap,
        homekitOverlap: item.homekitOverlap,
        authorizationRequired: item.status.includes('AUTHORIZATION_REQUIRED'),
        licenseReviewRequired: item.status.includes('LICENSE_REVIEW_REQUIRED'),
        providers: item.providers.map((p) => ({
          id: p.id,
          kind: p.kind,
          requiresBle: p.requiresBle,
          requiresInternet: p.requiresInternet,
          status: p.status,
        })),
        upstream: item.upstream,
      }),
    ),
    ...EXCLUDED_CANDIDATES.map((c) => JSON.stringify({ type: 'excluded', ...c })),
    '',
  ];
  return lines.join('\n');
}

validateCatalog();
const headerPath = resolve(import.meta.dirname, '../generated/drivers.h');
const inventoryPath = resolve(import.meta.dirname, '../generated/catalog-inventory.jsonl');
const header = generateDriversHeader();
const inventory = generateInventoryJsonl();

if (process.argv[2] === '--write') {
  mkdirSync(dirname(headerPath), { recursive: true });
  writeFileSync(headerPath, header);
  writeFileSync(inventoryPath, inventory);
  console.log(`catalog-gen: wrote ${headerPath} and ${inventoryPath}`);
} else {
  const curHeader = readFileSync(headerPath, 'utf8');
  const curInv = readFileSync(inventoryPath, 'utf8');
  if (curHeader !== header) throw new Error('Stale firmware/nano/generated/drivers.h');
  if (curInv !== inventory)
    throw new Error('Stale firmware/nano/generated/catalog-inventory.jsonl');
  console.log(
    `catalog-gen: OK (${UNIFIED_INTEGRATION_CATALOG.length} integrations, ${REGIONAL_FIRMWARE_PROFILES.length} profiles, ${COUNTRY_CATALOG.length} countries, ${EXCLUDED_CANDIDATES.length} excluded)`,
  );
}
