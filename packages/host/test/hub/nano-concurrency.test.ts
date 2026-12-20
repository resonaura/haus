/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Wave 2D concurrent TLS multi-user responsiveness, slow-device isolation, async action API
 * (202 Accepted / GET /api/actions / cancel / RBAC), and parallel scene execution test against
 * the real C++23 `nano-tls-server` binary over pinned OpenSSL TLS 1.2/1.3 sockets.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NanoProcess,
  ensureNanoTlsServerBinary,
  pinnedHttps,
  versionedPath,
} from './nano-slice-harness.js';

interface MockHttpDevice {
  readonly port: number;
  isOn: () => boolean;
  hits: () => number;
  close: () => Promise<void>;
}

async function startDelayedShelly(delayMs: number): Promise<MockHttpDevice> {
  let on = false;
  let hitCount = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hitCount += 1;
      const body = Buffer.concat(chunks).toString('utf8');
      const reply = () => {
        if (req.url?.startsWith('/rpc/Switch.Set')) {
          const parsed = JSON.parse(body) as { on?: boolean };
          on = Boolean(parsed.on);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ output: on }));
      };
      if (delayMs > 0) setTimeout(reply, delayMs);
      else reply();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('listen failed');
  return {
    port: addr.port,
    isOn: () => on,
    hits: () => hitCount,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function pairClient(
  port: number,
  certPem: string,
  hubId: string,
  homeId: string,
  clientId: string,
  adminBearer: string,
  role: 'member' | 'guest',
): Promise<string> {
  const ch = await pinnedHttps(port, certPem, {
    method: 'POST',
    path: '/api/auth/challenge',
    bearer: adminBearer,
    body: { clientName: clientId, role },
  });
  expect(ch.status).toBe(201);
  const b = ch.body as { sessionId: string; nonce: string; challengeCode: string };
  const cf = await pinnedHttps(port, certPem, {
    method: 'POST',
    path: '/api/auth/confirm',
    body: {
      sessionId: b.sessionId,
      challengeCode: b.challengeCode,
      nonce: b.nonce,
      clientId,
      clientName: clientId,
      expectedHubId: hubId,
      expectedHomeId: homeId,
    },
  });
  expect(cf.status).toBe(201);
  const grantId = (cf.body as { grant: { grantId: string } }).grant.grantId;
  const pr = await pinnedHttps(port, certPem, {
    method: 'POST',
    path: '/api/auth/pair',
    body: { grantId },
  });
  expect(pr.status).toBe(200);
  return (pr.body as { credentials: { sessionToken: string } }).credentials.sessionToken;
}

describe('Nano Wave 2D concurrent TLS API, slow-device isolation & action tracking', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups
        .pop()?.()
        .catch(() => undefined);
    }
  });

  it('keeps TLS API & healthy devices responsive during slow-device I/O and tracks actions', async () => {
    const bin = ensureNanoTlsServerBinary();
    const dir = await mkdtemp(join(tmpdir(), 'haus-nano-conc-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const flashPath = join(dir, 'nano-conc.bin');

    const fast1 = await startDelayedShelly(0);
    const fast2 = await startDelayedShelly(0);
    const slow = await startDelayedShelly(350);
    cleanups.push(
      () => fast1.close(),
      () => fast2.close(),
      () => slow.close(),
    );

    const { proc, boot } = await NanoProcess.spawn(bin, flashPath);
    cleanups.push(() => proc.stop());

    // Provision & claim admin + pair member & guest users.
    const prov = await pinnedHttps(boot.apPort, boot.certPem, {
      method: 'POST',
      path: '/api/provisioning/wifi',
      body: { ssid: 'HomeLAN', password: 'StrongWifiPassword123', pop: boot.setupPop },
    });
    expect(prov.status).toBe(200);

    const ch0 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/challenge',
      body: { clientName: 'Admin' },
    });
    const b0 = ch0.body as { sessionId: string; nonce: string };
    const cf0 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/confirm',
      body: {
        sessionId: b0.sessionId,
        setupPop: boot.setupPop,
        nonce: b0.nonce,
        clientId: 'admin-1',
        clientName: 'Admin',
        expectedHubId: boot.hubId,
        expectedHomeId: boot.homeId,
      },
    });
    const grant0 = (cf0.body as { grant: { grantId: string } }).grant.grantId;
    const pr0 = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/auth/pair',
      body: { grantId: grant0 },
    });
    const adminTok = (pr0.body as { credentials: { sessionToken: string } }).credentials
      .sessionToken;
    const memberTok = await pairClient(
      boot.staPort,
      boot.certPem,
      boot.hubId,
      boot.homeId,
      'member-1',
      adminTok,
      'member',
    );
    const guestTok = await pairClient(
      boot.staPort,
      boot.certPem,
      boot.hubId,
      boot.homeId,
      'guest-1',
      adminTok,
      'guest',
    );

    // Admit 2 healthy devices + 1 slow (350 ms) device.
    for (const [id, port, name] of [
      [1, fast1.port, 'FastLamp1'],
      [2, fast2.port, 'FastLamp2'],
      [3, slow.port, 'SlowHeater3'],
    ] as const) {
      const add = await pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/devices',
        bearer: adminTok,
        body: {
          id,
          protocol: 'shelly_gen2',
          host: '127.0.0.1',
          port,
          name,
          stableId: name,
        },
      });
      expect(add.status).toBe(201);
    }

    // 1. Fire synchronous command to 350 ms slow device; concurrently hit GET /api/status and fast1 command!
    const slowPromise = pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices/3/command',
      bearer: adminTok,
      body: { command: 'turn_on' },
    });
    await new Promise((r) => setTimeout(r, 30));

    const t0 = performance.now();
    const [statusRes, fastCmdRes] = await Promise.all([
      pinnedHttps(boot.staPort, boot.certPem, { path: '/api/status', bearer: guestTok }),
      pinnedHttps(boot.staPort, boot.certPem, {
        method: 'POST',
        path: '/api/devices/1/command',
        bearer: memberTok,
        body: { command: 'turn_on' },
      }),
    ]);
    const concurrentMs = performance.now() - t0;

    expect(statusRes.status).toBe(200);
    expect(fastCmdRes.status).toBe(200);
    expect((fastCmdRes.body as { ok: boolean; actionId: number }).ok).toBe(true);
    expect((fastCmdRes.body as { actionId: number }).actionId).toBeGreaterThan(0);
    // Proves neither GET /api/status nor fast1 waited behind the 350 ms slow device!
    expect(concurrentMs).toBeLessThan(220);

    const slowRes = await slowPromise;
    expect(slowRes.status).toBe(200);
    expect(slow.isOn()).toBe(true);
    expect(fast1.isOn()).toBe(true);

    // 2. Async 202 Accepted mode + GET /api/actions/:id + RBAC cancel enforcement!
    const asyncCmd = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices/3/command?async=1',
      bearer: memberTok,
      body: { command: 'turn_off' },
    });
    expect(asyncCmd.status).toBe(202);
    const asyncBody = asyncCmd.body as { accepted: boolean; actionId: number; status: string };
    expect(asyncBody.accepted).toBe(true);
    expect(asyncBody.status).toBe('queued');

    // Guest cannot cancel (RBAC fail-closed), unauthenticated gets 401.
    const unauthCancel = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: `/api/actions/${asyncBody.actionId}/cancel`,
    });
    expect(unauthCancel.status).toBe(401);
    const guestCancel = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: `/api/actions/${asyncBody.actionId}/cancel`,
      bearer: guestTok,
    });
    expect(guestCancel.status).toBe(403);

    // Member cancels in-flight slow command cleanly.
    const cancelRes = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: `/api/actions/${asyncBody.actionId}/cancel`,
      bearer: memberTok,
    });
    expect(cancelRes.status).toBe(200);

    // Wait for slow worker to settle, then verify GET /api/actions/:id & GET /api/actions accounting!
    await new Promise((r) => setTimeout(r, 420));
    const actDetail = await pinnedHttps(boot.staPort, boot.certPem, {
      path: `/api/actions/${asyncBody.actionId}`,
      bearer: guestTok,
    });
    expect(actDetail.status).toBe(200);
    expect((actDetail.body as { status: string }).status).toBe('cancelled');

    // 3. Parallel scene activation over TLS across fast1 + fast2.
    const heads = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/sync/heads',
      bearer: adminTok,
    });
    const configRevision = (heads.body as { configRevision: string }).configRevision;
    const scCreate = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/scenes?ifConfig=' + configRevision,
      bearer: adminTok,
      body: { id: 7, name: 'Evening', endpointId: 1, value: 0, endpointId2: 2, value2: 1 },
    });
    expect(scCreate.status).toBe(201);
    const scAct = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/scenes/7/activate',
      bearer: memberTok,
    });
    expect(scAct.status).toBe(200);
    expect(scAct.body as { activated: boolean; succeeded: number; failed: number }).toMatchObject({
      activated: true,
      succeeded: 2,
      failed: 0,
    });
    expect(fast1.isOn()).toBe(false);
    expect(fast2.isOn()).toBe(true);

    const request = async (path: string, body?: object, bearer = adminTok) =>
      pinnedHttps(boot.staPort, boot.certPem, {
        path:
          body && ['/api/scenes', '/api/automations'].includes(path)
            ? await versionedPath(boot, path, bearer)
            : path,
        bearer,
        ...(body ? { method: 'POST', body } : {}),
      });
    const members = [3, 99, 1].map((endpointId) => ({
      endpointId: String(endpointId),
      targetState: { on_off: true },
    }));
    expect((await request('/api/scenes', { id: 8, members })).status).toBe(201);
    expect(
      (await request('/api/scenes', { id: 8, members: [...members, ...members, ...members] }))
        .status,
    ).toBe(400);
    expect((await request('/api/scenes/8/activate', {}, guestTok)).status).toBe(403);
    const partial = await request('/api/scenes/8/activate?async=1', {}, memberTok);
    expect(partial.status).toBe(202);
    expect(partial.body).toMatchObject({
      status: 'running',
      pending: 2,
      failed: 1,
      stepResults: [
        { deviceId: 3 },
        { deviceId: 99, status: 'rejected', reason: 'device_not_found' },
        { deviceId: 1 },
      ],
    });
    const run =
      '/api/actions/scenes/' + String((partial.body as { executionId: number }).executionId);
    expect((await request(run + '/cancel', {}, guestTok)).status).toBe(403);
    await expect.poll(() => fast1.isOn()).toBe(true);
    await expect.poll(async () => (await request(run)).status).toBe(200);
    expect((await request(run)).body).toMatchObject({ status: 'partial', succeeded: 2, failed: 1 });
    expect(
      (await request('/api/automations', { id: 4, triggerEndpointId: 2, triggerTo: 0, sceneId: 8 }))
        .status,
    ).toBe(201);
    expect((await request('/api/automations')).body).toMatchObject({
      automations: [{ id: 4, sceneId: 8 }],
    });

    // Cancel overlapping writes to the same device after the first reached the wire.
    const repeated = [true, false].map((on_off) => ({ endpointId: '3', targetState: { on_off } }));
    expect((await request('/api/scenes', { id: 9, members: repeated })).status).toBe(201);
    const before = slow.hits();
    const queued = await request('/api/scenes/9/activate', { async: true }, memberTok);
    expect(queued.status).toBe(202);
    const cancelPath =
      '/api/actions/scenes/' + String((queued.body as { executionId: number }).executionId);
    await expect.poll(() => slow.hits()).toBe(before + 1);
    await request(cancelPath + '/cancel', {}, memberTok);
    await expect.poll(async () => (await request(cancelPath)).status).toBe(200);
    expect((await request(cancelPath)).body).toMatchObject({
      cancelled: 1,
      uncertain: 1,
      succeeded: 0,
    });
    expect(slow.hits()).toBe(before + 1);

    // 4. Verify exact accounting reconciliation via GET /api/actions!
    const allActions = await pinnedHttps(boot.staPort, boot.certPem, {
      path: '/api/actions',
      bearer: guestTok,
    });
    expect(allActions.status).toBe(200);
    const stats = (allActions.body as { stats: Record<string, number | boolean> }).stats;
    expect(stats.accountingOk).toBe(true);
    expect(stats.outstanding).toBe(0);
    const terminal =
      Number(stats.succeeded) +
      Number(stats.failed) +
      Number(stats.expired) +
      Number(stats.cancelled) +
      Number(stats.superseded) +
      Number(stats.unknown);
    expect(Number(stats.accepted)).toBe(terminal);
  }, 30_000);
});
