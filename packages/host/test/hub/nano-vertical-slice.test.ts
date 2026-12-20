/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Wave 1 §9 cross-language journeys use the real C++ runtime, file-backed flash,
// pinned TLS, loopback Shelly/WLED peers and production sync and pairing modules.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CapabilityNegotiator, parseCapabilityManifest } from '@haus/core/capabilities';
import { parseDiscoveredHub } from '@haus/core/pairing';
import { KvSyncReplicaStore } from '@haus/core/sync';
import { HubStateSync } from '../../src/hub/management/hub-sync.js';
import { createKvCapabilityCache } from '../../src/hub/management/hub-sync-wiring.js';
import { parseDevices } from '../../src/hub/types.js';
import {
  NanoProcess,
  ensureNanoTlsServerBinary,
  makePinnedApiGet,
  openFileKv,
  pinnedHttps,
  versionedPath,
  startMockLanDevices,
} from './nano-slice-harness.js';

describe('Secure Nano vertical slice over real TLS + real HAUS client contracts', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups
        .pop()?.()
        .catch(() => undefined);
    }
  });

  it('completes all 14 Wave 1 §9 user journeys end-to-end across reboot and reconnect', async () => {
    const bin = ensureNanoTlsServerBinary();
    const dir = await mkdtemp(join(tmpdir(), 'haus-nano-slice-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const flashPath = join(dir, 'nano-domain.bin');
    const clientKvPath = join(dir, 'client-kv.json');

    const lan = await startMockLanDevices();
    cleanups.push(() => lan.close());

    let { proc, boot } = await NanoProcess.spawn(bin, flashPath);
    cleanups.push(() => proc.stop());

    expect(boot.provisioned).toBe(false);
    expect(boot.apPort).toBeGreaterThan(0);
    expect(boot.tlsFingerprint).toMatch(/^[0-9a-f]{64}$/);

    // Verify untrusted default TLS fails closed (no self-signed bypass).
    await expect(
      pinnedHttps(boot.staPort, undefined, { path: '/api/auth/identity' }),
    ).rejects.toThrow();

    // 1. Secure SoftAP provisioning (STA rejected, wrong PoP rate-limited, valid PoP accepted).
    const staProv = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/provisioning/wifi',
      body: { ssid: 'HomeLAN', password: 'StrongWifiPassword123', pop: boot.setupPop },
    });
    expect(staProv.status).toBe(403);
    expect(staProv.peerFingerprint256).toBe(boot.tlsFingerprint);

    const badPop = await pinnedHttps(boot.apPort, boot.certPem, {
      method: 'POST',
      path: '/api/provisioning/wifi',
      body: { ssid: 'HomeLAN', password: 'StrongWifiPassword123', pop: 'WRONG-POP' },
    });
    expect(badPop.status).toBe(403);

    const fastRetry = await pinnedHttps(boot.apPort, boot.certPem, {
      method: 'POST',
      path: '/api/provisioning/wifi',
      body: { ssid: 'HomeLAN', password: 'StrongWifiPassword123', pop: boot.setupPop },
    });
    expect(fastRetry.status).toBe(429);

    await proc.command('tick 3000');
    const okProv = await pinnedHttps(boot.apPort, boot.certPem, {
      method: 'POST',
      path: '/api/provisioning/wifi',
      body: { ssid: 'HomeLAN', password: 'StrongWifiPassword123', pop: boot.setupPop },
    });
    expect(okProv.status).toBe(200);

    // 2. Hub discovery via canonical `_haus-hub._tcp` parser (`@haus/core/pairing`).
    const discovered = parseDiscoveredHub({
      type: '_haus-hub._tcp',
      name: 'Haus Nano',
      host: 'haus-nano.local',
      addresses: ['127.0.0.1'],
      port: boot.staPort,
      txt: boot.mdnsTxt,
    });
    expect(discovered).toBeDefined();
    expect(discovered?.url).toBe(`https://127.0.0.1:${boot.staPort}`);
    expect(discovered?.fingerprint).toBe(boot.tlsFingerprint);
    expect(discovered?.hubId).toBe(boot.hubId);

    const ident = await pinnedHttps(boot.staPort, boot.certPem, { path: '/api/auth/identity' });
    expect(ident.status).toBe(200);
    expect((ident.body as { hub: { tlsFingerprint: string } }).hub.tlsFingerprint).toBe(
      discovered?.fingerprint,
    );

    // 3. First-client pairing (unclaimed Hub requires setupPop + nonce, never leaks challengeCode).
    const unauthDevices = await pinnedHttps(boot.staPort, boot.certPem, { path: '/api/devices' });
    expect(unauthDevices.status).toBe(401);

    const ch1 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/challenge',
      body: { clientName: 'Owner Mac' },
    });
    expect(ch1.status).toBe(201);
    const ch1Body = ch1.body as { sessionId: string; nonce: string; challengeCode?: string };
    expect(ch1Body.challengeCode).toBeUndefined();

    const conf1 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/confirm',
      body: {
        sessionId: ch1Body.sessionId,
        setupPop: boot.setupPop,
        nonce: ch1Body.nonce,
        clientId: 'desktop-1',
        clientName: 'Owner Mac',
        expectedHubId: boot.hubId,
        expectedHomeId: boot.homeId,
      },
    });
    expect(conf1.status).toBe(201);
    const grant1 = (conf1.body as { grant: { grantId: string } }).grant.grantId;

    const pair1 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/pair',
      body: { grantId: grant1 },
    });
    expect(pair1.status).toBe(200);
    const adminToken = (pair1.body as { credentials: { sessionToken: string } }).credentials
      .sessionToken;
    expect(adminToken).toBeTruthy();

    // 4. Second-client admin approval + role escalation blocked.
    const ch2 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/challenge',
      body: { clientName: 'Guest Phone', role: 'admin' },
    });
    expect(ch2.status).toBe(201);
    const ch2Body = ch2.body as { sessionId: string; nonce: string; challengeCode?: string };
    expect(ch2Body.challengeCode).toBeUndefined();

    const pending = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/auth/pairing-requests',
      bearer: adminToken,
    });
    expect(pending.status).toBe(200);
    const reqs = (pending.body as { requests: Array<{ sessionId: string }> }).requests;
    expect(reqs.length).toBe(1);

    const approve = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/pairing-requests/approve',
      bearer: adminToken,
      body: { sessionId: ch2Body.sessionId, role: 'member' },
    });
    expect(approve.status).toBe(200);
    const approvedCode = (approve.body as { challengeCode: string }).challengeCode;
    expect(approvedCode).toHaveLength(6);

    const conf2 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/confirm',
      body: {
        sessionId: ch2Body.sessionId,
        challengeCode: approvedCode,
        nonce: ch2Body.nonce,
        clientId: 'phone-2',
        clientName: 'Guest Phone',
        role: 'admin',
        expectedHubId: boot.hubId,
        expectedHomeId: boot.homeId,
      },
    });
    expect(conf2.status).toBe(201);
    const pair2 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/pair',
      body: { grantId: (conf2.body as { grant: { grantId: string } }).grant.grantId },
    });
    expect(pair2.status).toBe(200);
    const pair2Creds = (pair2.body as { credentials: { sessionToken: string; role: string } })
      .credentials;
    expect(pair2Creds.role).toBe('member');
    const memberAddDenied = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices',
      bearer: pair2Creds.sessionToken,
      body: { name: 'Blocked', protocol: 'wled', host: '127.0.0.1', port: lan.port },
    });
    expect(memberAddDenied.status).toBe(403);

    // 5. Real CapabilityNegotiator + canonical parseCapabilityManifest() + ETag 304 + disk cache.
    const kv = openFileKv(clientKvPath);
    let lastCapStatus = 0;
    const capNegotiator = new CapabilityNegotiator(async (path, headers) => {
      const r = await pinnedHttps(boot.staPort, boot.certPem, {
        path,
        bearer: adminToken,
        headers,
      });
      lastCapStatus = r.status;
      return { status: r.status, etag: r.etag, body: r.body };
    }, createKvCapabilityCache(kv));

    const manifest = await capNegotiator.refresh();
    expect(lastCapStatus).toBe(200);
    expect(manifest).toBeDefined();
    const rawCap = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/capabilities',
      bearer: adminToken,
    });
    const parsedManifest = parseCapabilityManifest(rawCap.body);
    expect(parsedManifest?.revisionMatches).toBe(true);
    expect(parsedManifest?.capabilities.find((c) => c.id === 'camera.live')?.state).toBe(
      'unsupported',
    );
    expect(parsedManifest?.capabilities.find((c) => c.id === 'radio.bluetooth')?.state).toBe(
      'hardware-missing',
    );
    expect(parsedManifest?.capabilities.find((c) => c.id === 'security.pqPairing')?.state).toBe(
      'not-compiled',
    );
    expect(capNegotiator.view('camera.live').presentation).toBe('hidden');
    expect(capNegotiator.view('radio.bluetooth').presentation).toBe('hidden');
    expect(capNegotiator.view('hub.core').presentation).toBe('local');
    expect(capNegotiator.canUse('hub.core')).toBe(true);
    expect(capNegotiator.canUse('camera.live')).toBe(false);

    await capNegotiator.refresh();
    expect(lastCapStatus).toBe(304);

    // 6. Camera admission refusal + add real Shelly Gen2 and WLED devices parsed by parseDevices().
    const camDenied = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices',
      bearer: adminToken,
      body: {
        name: 'Porch Cam',
        protocol: 'hap',
        host: '127.0.0.1',
        port: 51826,
        homekitCategory: 17,
      },
    });
    expect(camDenied.status).toBe(409);

    const addShelly = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices',
      bearer: adminToken,
      body: {
        name: 'Hall Relay',
        protocol: 'shelly_gen2',
        host: '127.0.0.1',
        port: lan.port,
        stableId: 'sh-1',
      },
    });
    expect(addShelly.status).toBe(201);

    const addWled = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices',
      bearer: adminToken,
      body: {
        name: 'Desk Strip',
        protocol: 'wled',
        host: '127.0.0.1',
        port: lan.port,
        stableId: 'wl-2',
      },
    });
    expect(addWled.status).toBe(201);

    const devResp = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/devices',
      bearer: adminToken,
    });
    const parsedDevices = parseDevices(devResp.body);
    expect(parsedDevices).toHaveLength(2);
    expect(parsedDevices[0]?.id).toBe('1');
    expect(parsedDevices[0]?.endpoints[0]?.capabilities[0]?.id).toBe('on_off');
    expect(parsedDevices[1]?.category).toBe('light');

    // Initial poll establishes confirmed baseline reportedOn=false before commands.
    expect((await proc.command('poll 1')).ok).toBe(true);
    expect((await proc.command('poll 2')).ok).toBe(true);

    // 7. Device command execution -> desired/optimistic MUST NOT overwrite reported state!
    const cmdOn = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices/1/command',
      bearer: adminToken,
      body: { command: 'turn_on' },
    });
    expect(cmdOn.status).toBe(200);
    expect(lan.state.shellyOn).toBe(true);
    expect(lan.state.shellyCmds).toBe(1);

    const beforePoll = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/states',
      bearer: adminToken,
    });
    const st1Before = (beforePoll.body as { states: Record<string, Record<string, unknown>> })
      .states['1'];
    expect(st1Before?.desiredOn).toBe(true);
    expect(st1Before?.optimistic).toBe(true);
    expect(st1Before?.reportedOn).toBe(false);

    // 8. Genuine reported-state acquisition via real HTTP poll clears optimistic and confirms reportedOn=true.
    expect((await proc.command('poll 1')).ok).toBe(true);
    const afterPoll = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/states',
      bearer: adminToken,
    });
    const st1After = (afterPoll.body as { states: Record<string, Record<string, unknown>> }).states[
      '1'
    ];
    expect(st1After?.reportedOn).toBe(true);
    expect(st1After?.optimistic).toBe(false);
    expect(st1After?.on).toBe(true);

    const post = async (path: string, body: unknown, bearer = adminToken) =>
      pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: /^\/api\/(rooms|groups|schedules|scenes|automations)$/.test(path)
          ? await versionedPath(boot, path, bearer)
          : path,
        bearer,
        body,
      });
    const get = (path: string, bearer = adminToken) =>
      pinnedHttps(boot.staPort, boot.certPem, { path, bearer });

    // 9. Room, group, schedule, and scene creation + activation.
    expect((await post('/api/rooms', { id: 'living', name: 'Living Room' })).status).toBe(201);
    expect(
      (await post('/api/groups', { id: 'lights', name: 'Main Lights', memberId: 2 })).status,
    ).toBe(201);
    expect(
      (
        await post('/api/schedules', {
          id: 1,
          name: 'Evening',
          hour: 21,
          minute: 0,
          endpointId: 2,
          on: true,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await post('/api/scenes', {
          id: 1,
          name: 'Focus',
          endpointId: 2,
          command: 'setLevel',
          value: 210,
        })
      ).status,
    ).toBe(201);
    expect((await post('/api/scenes/1/activate', undefined)).status).toBe(200);
    expect(lan.state.wledOn).toBe(true);
    expect(lan.state.wledBri).toBe(210);

    const multi = await post('/api/scenes', {
      id: 5,
      name: 'Reading',
      members: [
        { endpointId: '2', targetState: { brightness: 152, on_off: true } },
        { endpointId: '1', targetState: { on_off: true } },
      ],
    });
    expect(multi.status).toBe(201);
    const reading = await post('/api/scenes/5/activate', {});
    expect(reading.body).toMatchObject({ succeeded: 2, failed: 0, uncertain: 0 });
    expect(lan.state.wledBri).toBe(152);

    // 10 & 11. Persistent automation creation & autonomous execution on external reported-state flip.
    expect(
      (
        await post('/api/automations', {
          id: 10,
          triggerEndpointId: 1,
          triggerTo: 0,
          actionEndpointId: 2,
          actionValue: 0,
        })
      ).status,
    ).toBe(201);

    // Simulate physical Shelly wall switch turned OFF externally -> poll triggers automation -> WLED turns OFF!
    lan.state.shellyOn = false;
    expect((await proc.command('poll 1')).ok).toBe(true);
    expect(lan.state.wledOn).toBe(false);

    const alias = {
      id: 'rule-office_2026',
      name: 'Office',
      enabled: false,
      triggerEndpointId: 1,
      sceneId: 1,
    };
    expect((await post('/api/automations', alias)).status).toBe(201);
    expect((await post('/api/automations', { ...alias, triggerTo: 2 })).status).toBe(400);
    expect((await post('/api/automations', { ...alias, enabled: 'no' })).status).toBe(400);
    expect((await post('/api/automations', { ...alias, conditions: [{}] })).status).toBe(400);
    // 14a. Real HubStateSync + KvSyncReplicaStore + /api/sync/ack before reboot.
    const syncStore = new KvSyncReplicaStore(kv);
    const sync1 = new HubStateSync(makePinnedApiGet(boot.staPort, boot.certPem, adminToken), {
      store: syncStore,
      capabilities: capNegotiator,
    });
    const tick1 = await sync1.tick();
    expect(sync1.active).toBe(true);
    expect(tick1?.configChanged).toBe(true);
    expect(tick1?.states.states['1']?.reportedOn).toBe(false);
    tick1?.commit();

    const histHeads = (await makePinnedApiGet(
      boot.staPort,
      boot.certPem,
      adminToken,
    )('/api/sync/heads')) as { streams: Array<{ stream: string; head: number }> };
    const histHead = histHeads.streams.find((s) => s.stream === 'history')?.head ?? 0;
    expect(histHead).toBeGreaterThan(0);
    expect(
      (
        await post('/api/sync/ack', {
          ackedSeq: histHead,
          providerId: 'air-storage-1',
          generation: 1,
        })
      ).status,
    ).toBe(200);

    // 12. Hard reboot: kill OS process and boot a brand-new Nano process on the SAME NOR flash!
    const oldBoot = boot;
    await proc.stop();
    ({ proc, boot } = await NanoProcess.spawn(bin, flashPath));
    cleanups.push(() => proc.stop());

    expect(boot.provisioned).toBe(true);
    expect(boot.apPort).toBe(0);
    expect(boot.hubId).toBe(oldBoot.hubId);
    expect(boot.homeId).toBe(oldBoot.homeId);
    expect(boot.tlsFingerprint).toBe(oldBoot.tlsFingerprint);
    expect(boot.certPem).toBe(oldBoot.certPem);

    const postRebootDevs = await get('/api/devices');
    expect(postRebootDevs.status).toBe(200);
    expect(parseDevices(postRebootDevs.body)).toHaveLength(2);
    expect(((await get('/api/rooms')).body as { rooms: unknown[] }).rooms).toHaveLength(1);
    const recovered = ((await get('/api/automations')).body as { automations: unknown[] })
      .automations;
    expect(recovered).toHaveLength(2);
    expect(recovered).toContainEqual(expect.objectContaining(alias));
    expect(recovered).toContainEqual(expect.objectContaining({ id: 10, actionEndpointId: 2 }));

    // 13. Network outage & reconnect reconciliation.
    expect((await proc.command('wifi_down')).lanReady).toBe(false);
    lan.state.shellyOn = true;
    expect((await proc.command('wifi_up')).lanReady).toBe(true);
    await proc.command('tick 1000');

    // 14b. Fresh client HubStateSync restores persisted disk replica & syncs delta after reboot+reconnect!
    const sync2 = new HubStateSync(makePinnedApiGet(boot.staPort, boot.certPem, adminToken), {
      store: new KvSyncReplicaStore(openFileKv(clientKvPath)),
    });
    const tick2 = await sync2.tick();
    expect(sync2.active).toBe(true);
    expect(tick2?.states.states['1']?.reportedOn).toBe(true);
  }, 60_000);
});
