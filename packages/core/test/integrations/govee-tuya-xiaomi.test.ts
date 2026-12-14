/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  HausGoveeCore,
  TUYA_OEM_BRAND_PROFILES,
  TuyaDataPointEngine,
  XIAOMI_REGIONAL_ENDPOINTS,
  XiaomiAuthManager,
  evaluateTuyaLanEligibility,
  mapMiotDeviceToHaus,
  migrateLegacyXiaomiMiotDevices,
  resolveGoveeSkuCapabilities,
  resolveTuyaAuthorization,
  type GoveeLanPort,
  type HausDevice,
  type XiaomiCredentialStore,
  type XiaomiOAuthTokens,
} from '../../src/index.js';

describe('Phase 76 unified Govee consolidation (Govee2MQTT lighting + Homebridge non-lights)', () => {
  it('resolves Govee2MQTT lighting SKUs and Homebridge Govee non-light categories in one registry', () => {
    const strip = resolveGoveeSkuCapabilities('H619A');
    expect(strip.isLight).toBe(true);
    expect(strip.segmentCount).toBeGreaterThan(0);
    expect(strip.supportsScenes).toBe(true);
    expect(strip.supportsLan).toBe(true);

    const outlet = resolveGoveeSkuCapabilities('H5082');
    expect(outlet.isLight).toBe(false);
    expect(outlet.kind).toBe('outlet_double');
    expect(outlet.channels).toBe(2);

    const leak = resolveGoveeSkuCapabilities('H5054');
    expect(leak.kind).toBe('sensor_leak');

    const humidifier = resolveGoveeSkuCapabilities('H7142');
    expect(humidifier.kind).toBe('humidifier');

    const kettle = resolveGoveeSkuCapabilities('H7170');
    expect(kettle.kind).toBe('kettle');
  });

  it('prefers LAN locally, routes cloud-only RGBIC segments to Cloud API, blocks BLE on Nano, and deduplicates bursts', async () => {
    let lanStarts = 0;
    const lanSent: Array<{ ip: string; payload: Record<string, unknown> }> = [];
    const cloudCalls: Array<{ url: string; body: unknown }> = [];
    let bleCalls = 0;

    const lan: GoveeLanPort = {
      async start() {
        lanStarts += 1;
      },
      async stop() {},
      async scan() {
        return [{ ip: '192.168.1.42', device: 'AA:BB:CC:DD:EE:FF', sku: 'H619A' }];
      },
      async sendCommand(ip, payload) {
        lanSent.push({ ip, payload });
        return true;
      },
    };

    const fetchFn: typeof fetch = async (input, init) => {
      cloudCalls.push({
        url: String(input),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ code: 200, message: 'success', data: [] }), {
        status: 200,
      });
    };

    const core = new HausGoveeCore({
      allowBle: false,
      apiKey: 'test-key',
      fetchFn,
      lan,
      ble: {
        async sendCommand() {
          bleCalls += 1;
          return true;
        },
      },
    });

    // Lazy init: LAN must NOT start until discoverLan() or sendCommand() runs
    expect(lanStarts).toBe(0);
    const found = await core.discoverLan();
    expect(lanStarts).toBe(1);
    expect(found).toHaveLength(1);
    const id = found[0]!.id;

    // Power ON goes over LAN (local-first, zero internet needed)
    const r1 = await core.executeCommand(id, { type: 'power', on: true });
    expect(r1.ok).toBe(true);
    expect(r1.transportUsed).toBe('lan');
    expect(r1.requiresInternet).toBe(false);
    expect(lanSent).toHaveLength(1);

    // Burst duplicate within dedup window is coalesced
    const rDup = await core.executeCommand(id, { type: 'power', on: true });
    expect(rDup.ok).toBe(true);
    expect(rDup.deduped).toBe(true);
    expect(lanSent).toHaveLength(1);

    // RGBIC segment control requires Cloud OpenAPI v2 and marks requiresInternet: true
    const rSeg = await core.executeCommand(id, {
      type: 'segment_rgb',
      segments: [0, 1, 2],
      r: 255,
      g: 80,
      b: 0,
    });
    expect(rSeg.ok).toBe(true);
    expect(rSeg.transportUsed).toBe('cloud');
    expect(rSeg.requiresInternet).toBe(true);
    expect(cloudCalls).toHaveLength(1);

    // BLE-only SKU on Nano (allowBle: false) must NEVER invoke BLE transport
    const bleDev = core.upsertDevice({
      rawId: '11:22:33:44:55:66',
      sku: 'H6102',
      name: 'BLE Strip',
      transport: 'ble',
    });
    const rBle = await core.executeCommand(bleDev.id, { type: 'power', on: true });
    expect(rBle.ok).toBe(false);
    expect(bleCalls).toBe(0);
  });

  it('migrates duplicate Govee2MQTT and Homebridge Govee legacy devices into one canonical ID preserving rooms', () => {
    const core = new HausGoveeCore({ allowBle: false });
    const mkLegacy = (
      id: string,
      model: string,
      name: string,
      roomId: string,
      instanceId: string,
      externalId: string,
      address?: string,
    ): HausDevice => ({
      id,
      stableKey: id,
      name,
      manufacturer: 'Govee',
      model,
      category: 'lighting',
      roomId,
      ...(address ? { address } : {}),
      source: { instanceId, externalId },
      connectivity: { protocol: address ? 'local_ip' : 'virtual' },
      availability: 'online',
      endpoints: [],
    });
    const report = core.migrateLegacyDevices([
      mkLegacy(
        'mqtt_gv2mqtt-aabbccddeeff',
        'H619A',
        'Desk Strip',
        'room-office',
        'mqtt',
        'gv2mqtt-aabbccddeeff',
        '192.168.1.50',
      ),
      mkLegacy(
        'homebridge:govee:AA:BB:CC:DD:EE:FF',
        'H619A',
        'Desk Strip HB',
        'room-other',
        'homebridge:govee',
        'AA:BB:CC:DD:EE:FF',
      ),
      mkLegacy(
        'homebridge:govee:00:11:22:33:44:55',
        'H7142',
        'Bedroom Humidifier',
        'room-bed',
        'homebridge:govee',
        '00:11:22:33:44:55',
      ),
    ]);

    expect(report.migratedCount).toBe(3);
    expect(report.deduplicatedCount).toBe(1);
    expect(core.listDevices()).toHaveLength(2);
    const strip = core.getDevice('govee:AABBCCDDEEFF');
    expect(strip?.roomId).toBe('room-office');
    expect(strip?.legacyIds).toContain('mqtt_gv2mqtt-aabbccddeeff');
    expect(strip?.legacyIds).toContain('homebridge:govee:AA:BB:CC:DD:EE:FF');

    const hausDev = core.toHausDevice(strip!);
    expect(hausDev.category).toBe('lighting');
    expect(hausDev.connectivity.protocol).toBe('local_ip');
  });
});

describe('Phase 76 Tuya DP engine, OEM product verification & authorization guard', () => {
  it('blocks silent Home Assistant client ID reuse and verifies OEM Product IDs + LAN eligibility', () => {
    expect(resolveTuyaAuthorization({}).status).toBe('AUTHORIZATION_REQUIRED');
    expect(resolveTuyaAuthorization({ hausClientId: 'HA_3y9q4ak7g4ephrvke' }).status).toBe(
      'AUTHORIZATION_REQUIRED',
    );
    expect(resolveTuyaAuthorization({ hausClientId: 'HAUS_PROD_CLIENT_01' }).status).toBe(
      'AUTHORIZED',
    );
    expect(TUYA_OEM_BRAND_PROFILES.length).toBeGreaterThanOrEqual(12);

    const batteryCheck = evaluateTuyaLanEligibility({
      batteryPowered: true,
      subDevice: false,
      ip: '192.168.1.80',
      localKey: '0123456789abcdef',
    });
    expect(batteryCheck.lanEligible).toBe(false);

    const mainsCheck = evaluateTuyaLanEligibility({
      batteryPowered: false,
      subDevice: false,
      ip: '192.168.1.81',
      localKey: '0123456789abcdef',
      protocolVersion: '3.4',
    });
    expect(mainsCheck.lanEligible).toBe(true);
  });

  it('routes Tuya plug commands over LAN first and falls back to Cloud when LAN unavailable', async () => {
    let lanCalled = 0;
    let cloudCalled = 0;
    const engine = new TuyaDataPointEngine({
      lan: {
        async sendDps() {
          lanCalled += 1;
          return true;
        },
        async queryDps() {
          return { '1': true };
        },
      },
      cloud: {
        async sendCommands() {
          cloudCalled += 1;
          return true;
        },
      },
    });

    engine.registerDevice({
      id: 'tuya-plug-1',
      name: 'Coffee Plug',
      category: 'cz',
      productId: 'pid-globe-1',
      ip: '192.168.1.90',
      localKey: '0123456789abcdef',
      protocolVersion: '3.3',
      subDevice: false,
      batteryPowered: false,
      dps: {},
    });

    const lanRes = await engine.setCapability('tuya-plug-1', 'on_off', true);
    expect(lanRes).toEqual({ ok: true, transport: 'lan' });
    expect(lanCalled).toBe(1);
    expect(cloudCalled).toBe(0);

    engine.registerDevice({
      id: 'tuya-sub-1',
      name: 'Battery Door Sensor',
      category: 'cz',
      productId: 'pid-sub-1',
      protocolVersion: '3.3',
      subDevice: true,
      batteryPowered: true,
      dps: {},
    });

    const cloudRes = await engine.setCapability('tuya-sub-1', 'on_off', false);
    expect(cloudRes).toEqual({ ok: true, transport: 'cloud' });
    expect(cloudCalled).toBe(1);
  });
});

describe('Phase 76 Xiaomi Home clean-room OAuth 2.0 single-flight auth & MIoT migration', () => {
  it('enforces single-flight concurrent refresh, atomic persistence across reboot, backoff, and permanent revocation', async () => {
    let now = 1_700_000_000_000;
    let persisted: XiaomiOAuthTokens | undefined = {
      accessToken: 'old-access',
      refreshToken: 'refresh-v1',
      expiresAtMs: now + 30_000,
      issuedAtMs: now - 3_600_000,
      region: 'de',
      uid: 'mi-user-42',
      tokenRevision: 1,
    };
    let saveCount = 0;
    let refreshCalls = 0;

    const store: XiaomiCredentialStore = {
      async load() {
        return persisted;
      },
      async saveAtomic(_entryId, tokens) {
        saveCount += 1;
        persisted = tokens;
      },
      async delete() {
        persisted = undefined;
      },
    };

    const transport = {
      async refreshToken(params: { readonly refreshToken: string }) {
        refreshCalls += 1;
        expect(params.refreshToken).toBe('refresh-v1');
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true as const,
          accessToken: 'new-access-v2',
          refreshToken: 'refresh-v2',
          expiresInSec: 7200,
          serverTimeMs: now,
        };
      },
    };

    const auth1 = new XiaomiAuthManager({
      entryId: 'xiaomi-main',
      clientId: 'HAUS_MI_CLIENT_TEST',
      store,
      transport,
      nowMs: () => now,
    });
    await auth1.restore();

    const results = await Promise.all([
      auth1.getValidAccessToken(),
      auth1.getValidAccessToken(),
      auth1.getValidAccessToken(),
      auth1.getValidAccessToken(),
      auth1.getValidAccessToken(),
    ]);
    expect(refreshCalls).toBe(1);
    expect(saveCount).toBe(1);
    expect(results).toEqual([
      'new-access-v2',
      'new-access-v2',
      'new-access-v2',
      'new-access-v2',
      'new-access-v2',
    ]);

    const auth2 = new XiaomiAuthManager({
      entryId: 'xiaomi-main',
      clientId: 'HAUS_MI_CLIENT_TEST',
      store,
      transport: {
        async refreshToken() {
          return { ok: false as const, permanentRevocation: true, errorCode: 'invalid_grant' };
        },
      },
      nowMs: () => now,
    });
    await auth2.restore();
    expect(auth2.getState().status).toBe('authenticated');
    expect(await auth2.getValidAccessToken()).toBe('new-access-v2');

    now += 7_300_000;
    await expect(auth2.getValidAccessToken()).rejects.toThrow(/reauth|invalid_grant/);
    expect(auth2.getState().status).toBe('reauth_required');
    expect(XIAOMI_REGIONAL_ENDPOINTS.de).toContain('de.');
  });

  it('maps MIoT devices to HausDevice and migrates legacy xiaomi_miot entities preserving rooms', () => {
    const dev = mapMiotDeviceToHaus(
      {
        did: '12345678',
        model: 'zhimi.airpurifier.mb5',
        name: 'Air Purifier 4',
        urn: 'urn:miot-spec-v2:device:air-purifier:0000A007:zhimi-mb5:1',
        lanIp: '192.168.1.77',
        online: true,
        properties: [{ siid: 2, piid: 1, name: 'on', format: 'bool', access: ['read', 'write'] }],
      },
      { '2.1': true },
    );
    expect(dev.category).toBe('climate');
    expect(dev.connectivity.protocol).toBe('local_ip');

    const legacy: HausDevice[] = [
      {
        ...dev,
        id: 'xiaomi_miot:12345678',
        roomId: 'room-living',
        source: { instanceId: 'xiaomi_miot', externalId: '12345678' },
      },
    ];
    const migrated = migrateLegacyXiaomiMiotDevices(legacy);
    expect(migrated.aliases).toEqual([
      { legacyId: 'xiaomi_miot:12345678', canonicalId: 'xiaomi:12345678' },
    ]);
    expect(migrated.preservedRooms['xiaomi:12345678']).toBe('room-living');
    expect(migrated.requiresInitialOAuth).toBe(true);
  });
});
