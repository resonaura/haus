/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  HausGoveeCore,
  TuyaDataPointEngine,
  XIAOMI_REGIONAL_ENDPOINTS,
  XiaomiAuthManager,
  evaluateTuyaLanEligibility,
  executeXiaomiMiotWrite,
  normalizeGoveeMac,
  parseXiaomiMiotMqttEvent,
  resolveGoveeSkuCapabilities,
  resolveTuyaAuthProvider,
  resolveXiaomiAuthProvider,
  type HausDevice,
  type XiaomiCredentialStore,
  type XiaomiOAuthTokens,
} from '../../src/index.js';

describe('Phase 76.1 dev vs prod auth separation, Xiaomi recovery, Tuya WAN/MQTT, Govee live quirks', () => {
  it('separates Tuya development HA Core provider from production commercial Client ID gate', () => {
    const dev = resolveTuyaAuthProvider({
      mode: 'development',
      devClientId: 'HA_DEV_LOCAL_SESSION_ID',
    });
    expect(dev.authorized).toBe(true);
    expect(dev.status).toBe('DEV_AUTHORIZED');
    expect(dev.providerKind).toBe('ha_core_development');
    expect(dev.commercialReleaseBlocker).toBe(true);

    const devNoId = resolveTuyaAuthProvider({ mode: 'development' });
    expect(devNoId.authorized).toBe(false);

    const prodMissing = resolveTuyaAuthProvider({ mode: 'production' });
    expect(prodMissing.authorized).toBe(false);
    expect(prodMissing.status).toBe('AUTHORIZATION_REQUIRED');
    expect(prodMissing.commercialReleaseBlocker).toBe(true);

    const prodHaBlocked = resolveTuyaAuthProvider({
      mode: 'production',
      hausClientId: 'HA_3y9q4ak7g4ephrvke',
    });
    expect(prodHaBlocked.authorized).toBe(false);

    const prodValid = resolveTuyaAuthProvider({
      mode: 'production',
      hausClientId: 'HAUS_PROD_TUYA_01',
    });
    expect(prodValid.authorized).toBe(true);
    expect(prodValid.status).toBe('AUTHORIZED');
    expect(prodValid.commercialReleaseBlocker).toBe(false);
  });

  it('rejects Tuya Cloud public WAN IPs from LAN eligibility and decodes live pc/mcs/cz MQTT events', () => {
    const wanRejected = evaluateTuyaLanEligibility({
      batteryPowered: false,
      subDevice: false,
      ip: '45.44.49.8',
      localKey: '0123456789abcdef',
      protocolVersion: '3.4',
    });
    expect(wanRejected.lanEligible).toBe(false);
    expect(wanRejected.reason).toBe('non_local_wan_ip_from_cloud');

    const engine = new TuyaDataPointEngine({});
    engine.registerDevice({
      id: 'eb-surge',
      name: 'Workspace Surge',
      category: 'pc',
      productId: 'ggeue4usxzevml5p',
      ip: '192.168.4.215',
      localKey: '0123456789abcdef',
      protocolVersion: '3.4',
      subDevice: false,
      batteryPowered: false,
      dps: {},
    });
    const pcReadings = engine.applyMqttStatusEvent('eb-surge', [
      { code: 'switch_1', value: true },
      { code: 'switch_2', value: false },
    ]);
    expect(pcReadings).toEqual({ on_off: true, on_off_2: false });

    engine.registerDevice({
      id: 'eb-door',
      name: 'Guinea Pigs Door',
      category: 'mcs',
      productId: 'csj3dt6jfabhbptr',
      protocolVersion: '3.3',
      subDevice: false,
      batteryPowered: true,
      dps: {},
    });
    const mcsReadings = engine.applyMqttStatusEvent('eb-door', [
      { code: 'doorcontact_state', value: false },
      { code: 'battery_percentage', value: 100 },
    ]);
    expect(mcsReadings).toEqual({ contact: false, battery: 100 });

    const plug = {
      id: 'eb-plug',
      name: 'Washing Machine',
      category: 'cz',
      productId: 'xfskz1oxl8bhbxna',
      ip: '192.168.5.42',
      localKey: '0123456789abcdef',
      protocolVersion: '3.4' as const,
      subDevice: false,
      batteryPowered: false,
      dps: { cur_voltage: 1181, cur_power: 150 },
    };
    engine.registerDevice(plug);
    expect(engine.normalizeReadings(plug)).toEqual({
      voltage_v: 118.1,
      power_w: 15,
    });
  });

  it('supports Xiaomi dev bridge, internet-outage session recovery, MIoT MQTT events, local-first write, and excludes RU', async () => {
    expect('ru' in XIAOMI_REGIONAL_ENDPOINTS).toBe(false);

    const devAuth = resolveXiaomiAuthProvider({
      mode: 'development',
      region: 'de',
      devHaSessionReady: true,
    });
    expect(devAuth.authorized).toBe(true);
    expect(devAuth.status).toBe('DEV_AUTHORIZED');
    expect(devAuth.commercialReleaseBlocker).toBe(true);

    const prodBlocked = resolveXiaomiAuthProvider({ mode: 'production', region: 'de' });
    expect(prodBlocked.authorized).toBe(false);
    expect(prodBlocked.status).toBe('AUTHORIZATION_REQUIRED');

    let now = 1_800_000_000_000;
    let online = false;
    let persisted: XiaomiOAuthTokens | undefined = {
      accessToken: 'tok-v1',
      refreshToken: 'ref-v1',
      expiresAtMs: now + 10_000,
      issuedAtMs: now - 3_600_000,
      region: 'de',
      uid: 'mi-99',
      tokenRevision: 1,
    };
    const store: XiaomiCredentialStore = {
      async load() {
        return persisted;
      },
      async saveAtomic(_id, t) {
        persisted = t;
      },
      async delete() {
        persisted = undefined;
      },
    };
    const mgr = new XiaomiAuthManager({
      entryId: 'mi-dev',
      clientId: 'HAUS_MI_TEST',
      store,
      nowMs: () => now,
      transport: {
        async refreshToken() {
          if (!online) return { ok: false, permanentRevocation: false, errorCode: 'network_down' };
          return { ok: true, accessToken: 'tok-v2', refreshToken: 'ref-v2', expiresInSec: 7200 };
        },
      },
    });
    await mgr.restore();
    await expect(mgr.getValidAccessToken()).rejects.toThrow(/network_down/);
    expect(mgr.getState().status).toBe('transient_backoff');

    // Internet returns: recoverFromNetworkOutage resets backoff and refreshes without forcing re-auth
    online = true;
    const recovered = await mgr.recoverFromNetworkOutage();
    expect(recovered).toBe('authenticated');
    expect(mgr.getState().status).toBe('authenticated');
    expect(await mgr.getValidAccessToken()).toBe('tok-v2');

    const events = parseXiaomiMiotMqttEvent({
      method: 'properties_changed',
      params: [{ did: '12345', siid: 2, piid: 1, value: true }, { bad: true }],
    });
    expect(events).toEqual([{ did: '12345', siid: 2, piid: 1, value: true }]);

    let cloudUsed = false;
    const res = await executeXiaomiMiotWrite(
      { did: '12345', lanIp: '192.168.4.55' },
      { siid: 2, piid: 1, value: true },
      {
        local: {
          async setProperty() {
            return false;
          },
          async getProperty() {
            return false;
          },
        },
        cloud: {
          async setProperty() {
            cloudUsed = true;
            return true;
          },
        },
      },
    );
    expect(res).toMatchObject({ ok: true, transport: 'cloud' });
    expect(cloudUsed).toBe(true);
  });

  it('normalizes live Haus Govee MQTT hash-suffix IDs, resolves H6022/H615D, sends snapshot, and paces Cloud bursts', async () => {
    expect(normalizeGoveeMac('mqtt_gv2mqtt-0AA36074F4EEEF30-95f5d9ce05534fdd')).toBe(
      '0AA36074F4EEEF30',
    );
    expect(normalizeGoveeMac('homebridge:homebridge-govee:0A:A3:60:74:F4:EE:EF:30')).toBe(
      '0AA36074F4EEEF30',
    );
    expect(resolveGoveeSkuCapabilities('H6022').segmentCount).toBe(15);
    expect(resolveGoveeSkuCapabilities('H615D').isLight).toBe(true);

    const timestamps: number[] = [];
    const bodies: unknown[] = [];
    const core = new HausGoveeCore({
      allowBle: false,
      apiKey: 'test-govee-key',
      minCloudCommandGapMs: 40,
      fetchFn: async (_url, init) => {
        timestamps.push(Date.now());
        if (init?.body) bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ code: 200, message: 'success' }), { status: 200 });
      },
    });
    const dev = core.upsertDevice({
      rawId: 'mqtt_gv2mqtt-0AA36074F4EEEF30-95f5d9ce05534fdd',
      sku: 'H6022',
      name: 'Table Lamp 2',
      transport: 'cloud',
    });
    expect(dev.id).toBe('govee:0AA36074F4EEEF30');

    const r1 = await core.executeCommand(dev.id, { type: 'snapshot', snapshotId: 42 });
    const r2 = await core.executeCommand(dev.id, { type: 'power', on: false });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(timestamps).toHaveLength(2);
    expect(timestamps[1]! - timestamps[0]!).toBeGreaterThanOrEqual(30);
    expect(
      (bodies[0] as { payload: { capability: { type: string; value: number } } }).payload
        .capability,
    ).toMatchObject({ type: 'devices.capabilities.dynamic_scene', value: 42 });

    const legacy: HausDevice[] = [
      {
        id: 'mqtt_gv2mqtt-0AA36074F4EEEF30-95f5d9ce05534fdd',
        stableKey: 'mqtt_gv2mqtt-0AA36074F4EEEF30-95f5d9ce05534fdd',
        name: 'Table Lamp 2',
        manufacturer: 'Govee',
        model: 'H6022',
        category: 'lighting',
        roomId: 'room-studio',
        source: { instanceId: 'mqtt', externalId: 'gv2mqtt-0AA36074F4EEEF30-95f5d9ce05534fdd' },
        connectivity: { protocol: 'mqtt' },
        availability: 'online',
        endpoints: [],
      },
    ];
    const mig = core.migrateLegacyDevices(legacy);
    expect(mig.migratedCount).toBe(1);
    expect(core.getDevice('govee:0AA36074F4EEEF30')?.roomId).toBe('room-studio');
  });
});
