/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  COUNTRY_CATALOG,
  EXCLUDED_CANDIDATES,
  REGIONAL_FIRMWARE_PROFILES,
  UNIFIED_INTEGRATION_CATALOG,
  XIAOMI_REGIONAL_ENDPOINTS,
  evaluateRegionalProfileSwitch,
  getCatalogInventorySummary,
  getCountryCatalog,
  getLogicalIntegration,
  getRecommendedProfileForCountry,
  nanoButtonAction,
  parseSetupCode,
  resolveIntegrationProvider,
  searchUnifiedCatalog,
  type ExecutionCapabilities,
} from '../../src/index.js';

const NANO_CAPS: ExecutionCapabilities = {
  kind: 'nano',
  runtimes: ['native', 'declarative-v1'],
  continuous: true,
  ble: false,
  internet: true,
};

const MINI_CAPS: ExecutionCapabilities = {
  kind: 'mini',
  runtimes: ['native', 'declarative-v1', 'wasm'],
  continuous: true,
  ble: true,
  internet: true,
};

const HUB_CAPS: ExecutionCapabilities = {
  kind: 'hub',
  runtimes: ['native', 'declarative-v1', 'node', 'python'],
  continuous: true,
  ble: true,
  internet: true,
};

describe('Phase 76 unified integration catalog & regional profiles', () => {
  it('maintains single-source-of-truth invariants across 53 integrations and 40 supported markets (RU and KP excluded, UA retained)', () => {
    const summary = getCatalogInventorySummary();
    expect(summary.totalVerified).toBeGreaterThanOrEqual(50);
    expect(summary.excludedNoUpstream).toBeGreaterThanOrEqual(15);
    expect(REGIONAL_FIRMWARE_PROFILES).toHaveLength(14);
    expect(COUNTRY_CATALOG).toHaveLength(40);

    const excludedIds = new Set(EXCLUDED_CANDIDATES.map((e) => e.id));
    for (const item of UNIFIED_INTEGRATION_CATALOG) {
      expect(excludedIds.has(item.id)).toBe(false);
      expect(item.status).not.toContain('NO_UPSTREAM_INTEGRATION');
      expect(item.upstream.length).toBeGreaterThan(0);
    }

    expect(getCountryCatalog('RU')).toBeUndefined();
    expect(getCountryCatalog('KP')).toBeUndefined();
    expect('ru' in XIAOMI_REGIONAL_ENDPOINTS).toBe(false);
    expect(getCountryCatalog('UA')?.name).toBe('Ukraine');

    for (const profile of REGIONAL_FIRMWARE_PROFILES) {
      expect(profile.bleEnabled).toBe(false);
      expect(profile.countries).not.toContain('RU');
      expect(profile.countries).not.toContain('KP');
    }
  });

  it('rejects BLE-only providers on Haus Nano (ble: false) while permitting them on Mini/Hub', () => {
    const plejd = getLogicalIntegration('plejd');
    expect(plejd).toBeDefined();
    const nanoPlejd = resolveIntegrationProvider(plejd!, NANO_CAPS);
    expect(nanoPlejd.selected).toBeUndefined();
    expect(nanoPlejd.requiresRemoteNode).toBe(true);
    expect(
      nanoPlejd.rejected.some(
        (r) => r.reason === 'ble_unavailable_on_node' || r.reason.startsWith('target_'),
      ),
    ).toBe(true);

    const hubPlejd = resolveIntegrationProvider(plejd!, HUB_CAPS);
    expect(hubPlejd.selected).toBeDefined();
    expect(hubPlejd.requiresRemoteNode).toBe(false);

    const govee = getLogicalIntegration('govee');
    expect(govee).toBeDefined();
    const nanoGovee = resolveIntegrationProvider(govee!, NANO_CAPS);
    expect(nanoGovee.selected?.requiresBle).toBe(false);
    expect(nanoGovee.compatible.every((p) => !p.requiresBle)).toBe(true);

    const miniGovee = resolveIntegrationProvider(govee!, MINI_CAPS);
    expect(miniGovee.selected).toBeDefined();
  });

  it('searches brands and OEM aliases and recommends regional profiles cleanly', () => {
    expect(searchUnifiedCatalog('Globe Suite').some((i) => i.id === 'tuya')).toBe(true);
    expect(searchUnifiedCatalog('Tapo').some((i) => i.id === 'tplink')).toBe(true);
    expect(getRecommendedProfileForCountry('CA').id).toBe('na');
    expect(getRecommendedProfileForCountry('DE').id).toBe('dach');
    expect(getRecommendedProfileForCountry('JP').id).toBe('jp');
    expect(getRecommendedProfileForCountry('AU').id).toBe('anz');
  });

  it('blocks silent driver loss when switching Nano regional firmware profiles', () => {
    const na = REGIONAL_FIRMWARE_PROFILES.find((p) => p.id === 'na')!;
    const jp = REGIONAL_FIRMWARE_PROFILES.find((p) => p.id === 'jp')!;
    const impact = evaluateRegionalProfileSwitch(na, jp, ['tuya', 'govee', 'wiz']);
    expect(impact.impactedActiveDrivers).toEqual(['govee', 'wiz']);
    expect(impact.safeWithoutMigration).toBe(false);
    expect(impact.addedDrivers).toContain('echonetlite');
  });

  it('enforces Haus Nano NO-Bluetooth SoftAP/LAN QR onboarding while preserving Mini BLE QR', () => {
    const proof = Buffer.alloc(16, 252).toString('base64url');
    const softap = parseSetupCode(
      `HAUSNANO:v1;id=1234567890abcdef;ap=HN-A1B2;pop=${proof};fp=123456ab;t=softap`,
    );
    expect(softap.nano?.transport).toBe('softap');
    expect(softap.nano?.softapSsid).toBe('HN-A1B2');
    expect(softap.nano?.bleName).toBeUndefined();

    const miniBle = parseSetupCode(
      `HAUSNANO:v1;id=1234567890abcdef;ble=HN-H2AD;pop=${proof};fp=123456ab;t=ble`,
    );
    expect(miniBle.nano?.transport).toBe('ble');
    expect(miniBle.nano?.bleName).toBe('HN-H2AD');

    expect(nanoButtonAction({ boot: false, claimed: false, clicks: 1, heldMs: 100 })).toBe(
      'open-softap',
    );
    expect(
      nanoButtonAction({ boot: false, claimed: false, clicks: 1, heldMs: 100, supportsBle: true }),
    ).toBe('open-ble');
  });
});
