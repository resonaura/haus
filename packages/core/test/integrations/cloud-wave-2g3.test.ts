/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CLOUD_INTEGRATION_MATRIX,
  EchoDeduplicator,
  HausGoveeCore,
  ProviderQuotaTracker,
  XiaomiAuthManager,
  assertSecureCloudEndpoint,
  assertXiaomiAccountRegionMatch,
  cancelXiaomiOAuthFlow,
  computeBackoffMs,
  createXiaomiOAuthFlow,
  executeXiaomiMiotWrite,
  isCloudMarketAllowed,
  isXiaomiMarketAllowed,
  parseRetryAfterMs,
  redactCloudSecrets,
  resolveXiaomiRouteState,
  selectXiaomiHomes,
  validateXiaomiOAuthCallback,
  xiaomiAccountKey,
  type GoveeLegacyMigrationItem,
  type XiaomiCredentialStore,
  type XiaomiOAuthTokens,
} from '../../src/index.js';

function startSimulator(
  handler: (
    reqUrl: URL,
    headers: Record<string, string | string[] | undefined>,
  ) => {
    status: number;
    headers?: Record<string, string>;
    body: unknown;
  },
): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const out = handler(reqUrl, req.headers);
      res.writeHead(out.status, {
        'content-type': 'application/json',
        ...out.headers,
      });
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Wave 2G.3 shared cloud contracts, matrix, security & resilience', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const s = servers.pop()!;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('publishes an honest cloud matrix with Nano staying LAN-only and commercial auth pending', () => {
    expect(CLOUD_INTEGRATION_MATRIX.map((r) => r.vendor)).toEqual(['tuya', 'xiaomi', 'govee']);
    for (const row of CLOUD_INTEGRATION_MATRIX) {
      expect(row.executionOwner).toBe('hub');
      expect(row.verificationStatus).toContain('SIMULATED');
      expect(row.verificationStatus).toContain('COMMERCIAL_AUTH_PENDING');
      expect(row.upstreamRev.length).toBeGreaterThan(5);
    }
  });

  it('enforces RU/KP market exclusion separately from server regions and UI languages', () => {
    expect(isCloudMarketAllowed('RU')).toBe(false);
    expect(isCloudMarketAllowed('kp')).toBe(false);
    expect(isXiaomiMarketAllowed('UA')).toBe(true);
    expect(isXiaomiMarketAllowed('CA')).toBe(true);
    expect(isXiaomiMarketAllowed('DE')).toBe(true);
    expect(isXiaomiMarketAllowed('JP')).toBe(true);
    expect(() =>
      createXiaomiOAuthFlow({
        flowId: 'f-ru',
        state: 'st-1',
        userId: 'u1',
        region: 'de',
        countryCode: 'RU',
      }),
    ).toThrow('xiaomi_market_excluded:RU');
  });

  it('enforces strict HTTPS endpoints and permits HTTP only on explicit loopback simulators', () => {
    expect(assertSecureCloudEndpoint('https://openapi.api.govee.com/')).toBe(
      'https://openapi.api.govee.com',
    );
    expect(() => assertSecureCloudEndpoint('http://openapi.api.govee.com')).toThrow(
      'insecure_cloud_endpoint',
    );
    expect(() => assertSecureCloudEndpoint('http://127.0.0.1:8080')).toThrow(
      'insecure_cloud_endpoint',
    );
    expect(assertSecureCloudEndpoint('http://127.0.0.1:8080/', { allowLoopbackHttp: true })).toBe(
      'http://127.0.0.1:8080',
    );
  });

  it('parses Retry-After, tracks per-provider cooldowns, and redacts cloud secrets', () => {
    expect(parseRetryAfterMs('30')).toBe(30_000);
    expect(parseRetryAfterMs('999999')).toBe(3_600_000);
    expect(computeBackoffMs(2, 1000, 60_000, 0.1)).toBe(4400);

    const quota = new ProviderQuotaTracker(100, 1000, 10_000);
    const wait = quota.recordRateLimit('12', 1000);
    expect(wait).toBe(12_000);
    expect(quota.canSend(5000)).toEqual({
      allowed: false,
      retryAfterMs: 8000,
      reason: 'cooldown_active',
    });
    expect(quota.canSend(13_500).allowed).toBe(true);
    quota.recordSuccess();
    expect(quota.getStats().consecutiveFailures).toBe(0);

    const redacted = redactCloudSecrets(
      'err access_token=tok_secret_12345 {"refresh_token":"ref_abc987","Govee-API-Key":"gk_99"} Authorization: Bearer xyz123456 Authorization: Basic dXNlcjpwYXNz user_code=MyCode99',
    );
    expect(redacted).not.toContain('tok_secret_12345');
    expect(redacted).not.toContain('ref_abc987');
    expect(redacted).not.toContain('gk_99');
    expect(redacted).not.toContain('xyz123456');
    expect(redacted).not.toContain('dXNlcjpwYXNz');
    expect(redacted).not.toContain('MyCode99');
  });

  it('fences stale reports, equal timestamps, off-on-off transitions, and LAN/cloud echoes', () => {
    const dedup = new EchoDeduplicator(64, 1500);
    expect(
      dedup.accept({ key: 'lamp1:on', value: false, tsMs: 1000, seq: 1, source: 'lan' }).accept,
    ).toBe(true);
    expect(
      dedup.accept({ key: 'lamp1:on', value: false, tsMs: 1200, seq: 2, source: 'cloud' }),
    ).toEqual({
      accept: false,
      reason: 'echo_duplicate',
    });
    // Genuine off -> on -> off transitions must all be accepted
    expect(
      dedup.accept({ key: 'lamp1:on', value: true, tsMs: 1300, seq: 3, source: 'lan' }).accept,
    ).toBe(true);
    expect(
      dedup.accept({ key: 'lamp1:on', value: false, tsMs: 1400, seq: 4, source: 'lan' }).accept,
    ).toBe(true);
    // Equal timestamp lower sequence rejected
    expect(
      dedup.accept({ key: 'lamp1:on', value: true, tsMs: 1400, seq: 3, source: 'cloud' }),
    ).toEqual({
      accept: false,
      reason: 'stale_sequence',
    });
  });

  it('validates Xiaomi OAuth state/user/region/expiry/cancel/replay and isolates two accounts', () => {
    const flow = createXiaomiOAuthFlow({
      flowId: 'x-1',
      state: 'nonce-abc',
      userId: 'user-a',
      region: 'de',
      countryCode: 'DE',
      nowMs: 1000,
      ttlMs: 5000,
    });
    expect(
      validateXiaomiOAuthCallback(flow, { state: 'nonce-abc', userId: 'user-b', nowMs: 1500 }),
    ).toEqual({
      ok: false,
      reason: 'user_mismatch',
    });
    expect(
      validateXiaomiOAuthCallback(flow, { state: 'wrong', userId: 'user-a', nowMs: 1500 }),
    ).toEqual({
      ok: false,
      reason: 'state_mismatch',
    });
    expect(
      validateXiaomiOAuthCallback(flow, {
        state: 'nonce-abc',
        userId: 'user-a',
        region: 'sg',
        nowMs: 1500,
      }),
    ).toEqual({ ok: false, reason: 'region_mismatch' });
    expect(
      validateXiaomiOAuthCallback(flow, { state: 'nonce-abc', userId: 'user-a', nowMs: 1500 }),
    ).toEqual({
      ok: true,
    });
    expect(
      validateXiaomiOAuthCallback(flow, { state: 'nonce-abc', userId: 'user-a', nowMs: 1600 }),
    ).toEqual({
      ok: false,
      reason: 'callback_replayed',
    });

    const cancelled = createXiaomiOAuthFlow({
      flowId: 'x-2',
      state: 'nonce-2',
      userId: 'user-a',
      region: 'us',
      nowMs: 1000,
    });
    cancelXiaomiOAuthFlow(cancelled);
    expect(
      validateXiaomiOAuthCallback(cancelled, { state: 'nonce-2', userId: 'user-a', nowMs: 1100 }),
    ).toEqual({
      ok: false,
      reason: 'flow_cancelled',
    });

    expect(xiaomiAccountKey('de', '100')).not.toBe(xiaomiAccountKey('us', '100'));
    expect(() => assertXiaomiAccountRegionMatch('de', 'sg')).toThrow('xiaomi_region_mismatch');
    const homes = selectXiaomiHomes(
      [
        { id: 'h1', name: 'EU Home', region: 'de' },
        { id: 'h2', name: 'US Home', region: 'us' },
      ],
      'de',
    );
    expect(homes.map((h) => h.id)).toEqual(['h1']);
  });

  it('prevents blind LAN->cloud race on uncertain Xiaomi writes and preserves local route on outage', async () => {
    let cloudCalls = 0;
    const resUncertain = await executeXiaomiMiotWrite(
      { did: 'mi-1', lanIp: '192.168.1.50', idempotent: false },
      { siid: 2, piid: 1, value: true },
      {
        local: {
          async setProperty() {
            throw new Error('socket_timeout');
          },
          async getProperty() {
            return undefined;
          },
        },
        cloud: {
          async setProperty() {
            cloudCalls += 1;
            return true;
          },
        },
      },
    );
    expect(resUncertain).toEqual({
      ok: false,
      outcome: 'uncertain',
      transport: 'local',
      reason: 'lan_transport_error',
    });
    expect(cloudCalls).toBe(0);

    expect(
      resolveXiaomiRouteState({
        lanIp: '192.168.1.50',
        hasLocalPort: true,
        cloudAuthorized: false,
        authStatus: 'reauth_required',
        marketAllowed: true,
      }),
    ).toBe('local');
    expect(
      resolveXiaomiRouteState({
        hasLocalPort: false,
        cloudAuthorized: false,
        authStatus: 'authorization_required',
        marketAllowed: true,
      }),
    ).toBe('unavailable');
  });

  it('handles Govee 429 Retry-After, 5xx, capability-gated subs, no blind LAN->cloud replay, and safe rollback migration', async () => {
    let mode: '429' | '500' | 'ok' = '429';
    const sim = await startSimulator(() => {
      if (mode === '429')
        return { status: 429, headers: { 'retry-after': '10' }, body: { code: 429 } };
      if (mode === '500') return { status: 500, body: { code: 500 } };
      return {
        status: 200,
        body: {
          code: 200,
          data: [{ device: 'AA:BB:CC:DD:EE:01', sku: 'H619A', deviceName: 'Strip' }],
        },
      };
    });
    servers.push(sim.server);

    const core = new HausGoveeCore({
      allowBle: false,
      allowInsecureLoopback: true,
      apiKey: 'sim-key',
      cloudBaseUrl: sim.url,
      fetchFn: globalThis.fetch.bind(globalThis),
      lan: {
        async start() {},
        async stop() {},
        async scan() {
          return [];
        },
        async sendCommand() {
          throw new Error('udp_timeout');
        },
      },
    });

    await expect(core.syncCloudDevices(1000)).rejects.toThrow('govee_cloud_http_429');
    await expect(core.syncCloudDevices(5000)).rejects.toThrow('govee_cloud_cooldown');
    mode = '500';
    await expect(core.syncCloudDevices(12_000)).rejects.toThrow('govee_cloud_http_500');
    mode = 'ok';
    const synced = await core.syncCloudDevices(20_000);
    expect(synced).toHaveLength(1);
    const id = synced[0]!.id;

    // Duplicate event subscriptions are coalesced.
    expect(core.subscribeDeviceEvents(id)).toEqual({ subscribed: true });
    expect(core.subscribeDeviceEvents(id)).toEqual({ subscribed: true, alreadySubscribed: true });

    // Local lighting with LAN IP routes to LAN and returns uncertain without cloud replay on error.
    core.upsertDevice({
      rawId: 'AA:BB:CC:DD:EE:01',
      sku: 'H619A',
      lanIp: '192.168.1.77',
      transport: 'lan',
    });
    const r = await core.executeCommand(id, { type: 'power', on: true }, 25_000);
    expect(r.ok).toBe(false);
    expect(r.outcome).toBe('uncertain');
    expect(r.transportUsed).toBe('lan');

    // Cloud-only effect stays on cloud route even when LAN exists.
    expect(
      core.resolveCapabilityRoute(id, { type: 'segment_rgb', segments: [0], r: 255, g: 0, b: 0 })
        .transport,
    ).toBe('cloud');

    // Safe migration: skips missing-MAC entries, flags SKU conflict, preserves rooms/names/favorites/refs, and rolls back on interrupt.
    const items: GoveeLegacyMigrationItem[] = [
      {
        id: 'legacy-no-mac',
        stableKey: 'legacy-no-mac',
        name: 'Strip',
        manufacturer: 'Govee',
        model: 'H619A',
        category: 'lighting',
        address: '192.168.1.77',
        source: { instanceId: 'govee2mqtt', externalId: 'no-mac-here' },
        connectivity: { protocol: 'local_ip' },
        availability: 'online',
        endpoints: [],
      },
      {
        id: 'mqtt_gv2mqtt-aabbccddee02',
        stableKey: 'mqtt_gv2mqtt-aabbccddee02',
        name: 'Hall Strip',
        manufacturer: 'Govee',
        model: 'H619A',
        category: 'lighting',
        roomId: 'hall',
        source: { instanceId: 'haus-mqtt', externalId: 'AA:BB:CC:DD:EE:02' },
        connectivity: { protocol: 'mqtt' },
        availability: 'online',
        endpoints: [],
        migrationMeta: {
          favorite: true,
          sceneRefs: ['scene-1'],
          automationRefs: ['rule-1'],
        },
      },
      {
        id: 'homebridge_aabbccddee02_conflict',
        stableKey: 'homebridge_aabbccddee02_conflict',
        name: 'Wrong SKU',
        manufacturer: 'Govee',
        model: 'H5082',
        category: 'power',
        source: { instanceId: 'homebridge:govee', externalId: 'AA:BB:CC:DD:EE:02' },
        connectivity: { protocol: 'local_ip' },
        availability: 'online',
        endpoints: [],
      },
    ];
    expect(() => core.migrateLegacyDevices(items, { interruptAfter: 2 })).toThrow(
      'govee_migration_interrupted_at:2',
    );
    expect(core.getDevice('AA:BB:CC:DD:EE:02')).toBeUndefined(); // rolled back cleanly!

    const report = core.migrateLegacyDevices(items);
    expect(report.migratedCount).toBe(1);
    expect(report.skippedCount).toBe(2);
    expect(report.ambiguous?.map((a) => a.reason)).toEqual([
      'missing_verified_mac',
      'sku_conflict',
    ]);
    expect(report.preservedFavorites).toEqual(['govee:AABBCCDDEE02']);
    expect(report.preservedRooms['govee:AABBCCDDEE02']).toBe('hall');
    expect(report.preservedNames?.['govee:AABBCCDDEE02']).toBe('Hall Strip');

    // Re-running migration is idempotent.
    const report2 = core.migrateLegacyDevices([items[1]!]);
    expect(report2.deduplicatedCount).toBe(1);
    expect(core.listDevices()).toHaveLength(2);
  });

  it('survives Xiaomi transient failures and keeps valid persisted credentials across outage recovery', async () => {
    let saved: XiaomiOAuthTokens | undefined;
    const store: XiaomiCredentialStore = {
      async load() {
        return saved;
      },
      async saveAtomic(_id, tokens) {
        saved = tokens;
      },
      async delete() {
        saved = undefined;
      },
    };
    let fail = true;
    const mgr = new XiaomiAuthManager({
      entryId: 'xm-1',
      clientId: 'haus-dev-test',
      store,
      nowMs: () => 10_000,
      transport: {
        async refreshToken() {
          if (fail) return { ok: false, permanentRevocation: false, errorCode: 'network_down' };
          return {
            ok: true,
            accessToken: 'acc-2',
            refreshToken: 'ref-2',
            expiresInSec: 3600,
          };
        },
      },
    });
    await mgr.commitInitialTokens({
      region: 'de',
      uid: 'u1',
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      issuedAtMs: 1000,
      expiresAtMs: 2000,
      tokenRevision: 1,
    });
    await expect(mgr.getValidAccessToken()).rejects.toThrow('xiaomi_refresh_transient');
    expect(mgr.getState().status).toBe('transient_backoff');
    fail = false;
    const recovered = await mgr.recoverFromNetworkOutage();
    expect(recovered).toBe('authenticated');
    expect(saved?.accessToken).toBe('acc-2');
    expect(saved?.tokenRevision).toBe(2);
  });
});
