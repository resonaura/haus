/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { createServer, request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embeddedRequest, startEmbeddedPairing, finishEmbeddedPairing } from '@haus/core/hub';
import { expect, it } from 'vitest';
import { openEmbedded } from '../../src/hub/security/embedded.js';
import {
  NanoProcess,
  ensureNanoTlsServerBinary,
  pinnedHttps,
  startMockLanDevices,
} from './nano-slice-harness.js';

interface ActionStats {
  accepted: number;
  rejected: number;
  succeeded: number;
  failed: number;
  expired: number;
  cancelled: number;
  superseded: number;
  unknown: number;
  queued: number;
  outstanding: number;
  accountingOk: boolean;
}

interface SceneResult {
  executionId: number;
  pending: number;
  succeeded: number;
  failed: number;
  uncertain: number;
  cancelled: number;
}

async function delayPeer(port: number, delayMs: number) {
  const server = createServer((req, res) => {
    setTimeout(() => {
      const proxy = httpRequest(
        { host: '127.0.0.1', port, method: req.method, path: req.url, headers: req.headers },
        (response) => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        },
      );
      proxy.on('error', () => res.writeHead(502).end());
      req.pipe(proxy);
    }, delayMs);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Mock peer address unavailable');
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function hostLatency(values: number[]) {
  values.sort((a, b) => a - b);
  return {
    p50: values[Math.ceil(values.length * 0.5) - 1],
    p95: values[Math.ceil(values.length * 0.95) - 1],
    max: values.at(-1),
  };
}

it('accounts for scene and interactive work while the compact device registry fills', async () => {
  const bin = ensureNanoTlsServerBinary(true);
  const dir = await mkdtemp(join(tmpdir(), 'haus-population-'));
  const { proc, boot } = await NanoProcess.spawn(bin, join(dir, 'flash'));
  const peers: Awaited<ReturnType<typeof startMockLanDevices>>[] = [];
  const delays: Awaited<ReturnType<typeof delayPeer>>[] = [];
  let closeTransport: (() => void) | undefined;
  try {
    const origin = 'https://127.0.0.1:' + boot.staPort;
    const { transport, hub } = await openEmbedded(origin, boot.tlsFingerprint);
    closeTransport = () => transport.close();
    const request = embeddedRequest(transport.fetch, origin);
    const claim = await startEmbeddedPairing(request, hub, 'Owner');
    const owner = await finishEmbeddedPairing(request, claim, 'owner', boot.setupPop);
    const admin = (path: string, body?: Record<string, unknown>) =>
      request('/api/' + path, body, owner.sessionToken);
    const tokens = [owner.sessionToken];
    for (let i = 1; i < 4; ++i) {
      const challenge = await startEmbeddedPairing(request, hub, 'Peer ' + i);
      const { challengeCode } = (await admin('auth/pairing-requests/approve', {
        sessionId: challenge.sessionId,
        role: 'member',
      })) as { challengeCode: string };
      const member = await finishEmbeddedPairing(request, challenge, 'peer-' + i, challengeCode);
      tokens.push(member.sessionToken);
    }
    const writeConfig = async (path: string, body: Record<string, unknown>) => {
      const heads = (await admin('sync/heads')) as { configRevision: string };
      return admin(path + '?ifConfig=' + heads.configRevision, body);
    };
    const actions = async () => ((await admin('actions')) as { stats: ActionStats }).stats;
    const admit = (id: number, port: number) => ({
      id,
      protocol: id % 2 ? 'wled' : 'shelly_gen2',
      host: '127.0.0.1',
      port,
      stableId: 'mock-' + id,
      name: 'Fixture ' + id,
    });
    const add = async () => {
      const peer = await startMockLanDevices();
      peers.push(peer);
      const id = peers.length;
      let port = peer.port;
      if (id === 3) {
        const delayed = await delayPeer(port, 35);
        delays.push(delayed);
        port = delayed.port;
      }
      await admin('devices', admit(id, port));
    };

    for (const population of [8, 16, 24]) {
      while (peers.length < population) await add();
      const offline = peers[population - 1];
      await offline.close();
      const members = [3, 4, 5, 6, population - 1, population].map((id) => ({
        endpointId: String(id),
        targetState: { on_off: true },
      }));
      await writeConfig('scenes', { id: 1, name: 'Parallel capacity', members });
      await writeConfig('scenes', {
        id: 2,
        name: 'Triggered capacity',
        members: [{ endpointId: '2', targetState: { on_off: true } }],
      });
      await writeConfig('automations', { id: 1, triggerEndpointId: 1, triggerTo: 0, sceneId: 2 });
      const automationCalls = peers[1].state.shellyCmds;

      const base = await actions();
      const readOnly = '/api/sync/snapshot?stream=config&limit=10';
      const snapshotMs: number[] = [];
      const commandMs: number[] = [];
      const dispatchMs: number[] = [];
      const settleMs: number[] = [];
      let sampledQueuePeak = 0;
      let offlineSteps = 0;
      let successfulSteps = 0;
      let uncertainSteps = 0;
      for (let wave = 0; wave < 40; ++wave) {
        const call = async (client: number, path: string, status: number, body?: unknown) => {
          const start = performance.now();
          const r = await pinnedHttps(boot.staPort, boot.certPem, {
            path,
            bearer: tokens[client],
            ...(body === undefined ? {} : { method: 'POST', body }),
          });
          expect(r.status).toBe(status);
          return [r.body, performance.now() - start] as const;
        };
        const start = performance.now();
        const [scene, command, snap, pending] = await Promise.all([
          call(0, '/api/scenes/1/activate?async=1', 202, {}),
          call(1, '/api/devices/1/command?async=1', 202, {
            command: wave % 2 ? 'turn_off' : 'turn_on',
          }),
          call(2, readOnly, 200),
          call(3, '/api/actions', 200),
        ]);
        dispatchMs.push(scene[1]);
        commandMs.push(command[1]);
        snapshotMs.push(snap[1]);
        sampledQueuePeak = Math.max(
          sampledQueuePeak,
          (pending[0] as { stats: ActionStats }).stats.queued,
        );
        const receipt = scene[0] as SceneResult;
        let terminal = receipt;
        await expect
          .poll(
            async () => {
              terminal = (await admin('actions/scenes/' + receipt.executionId)) as SceneResult;
              return terminal.pending;
            },
            { interval: 10, timeout: 4000 },
          )
          .toBe(0);
        settleMs.push(performance.now() - start);
        expect(terminal.succeeded + terminal.failed + terminal.cancelled + terminal.uncertain).toBe(
          6,
        );
        expect(terminal.succeeded).toBeGreaterThanOrEqual(4);
        expect(terminal.failed + terminal.uncertain).toBeGreaterThanOrEqual(1);
        successfulSteps += terminal.succeeded;
        offlineSteps += terminal.failed;
        uncertainSteps += terminal.uncertain;
        // A real protocol report confirms the alternating manual write and drives the rule.
        expect((await proc.command('poll 1')).ok).toBe(true);
      }
      let final = await actions();
      await expect
        .poll(async () => {
          final = await actions();
          return final.outstanding;
        })
        .toBe(0);
      expect(final.accountingOk).toBe(true);
      expect(final.accepted - base.accepted).toBeGreaterThanOrEqual(40 * 6);
      expect(peers[1].state.shellyOn).toBe(true);
      expect(peers[1].state.shellyCmds).toBeGreaterThan(automationCalls);
      expect(await admin('status')).toMatchObject({ devices: population });
      process.stdout.write(
        'compact population ' +
          JSON.stringify({
            population,
            waves: 40,
            clients: 4,
            accepted: final.accepted - base.accepted,
            rejected: final.rejected - base.rejected,
            successfulSteps,
            offlineSteps,
            uncertainSteps,
            sampledQueuePeak,
            commandMs: hostLatency(commandMs),
            snapshotMs: hostLatency(snapshotMs),
            dispatchMs: hostLatency(dispatchMs),
            settleMs: hostLatency(settleMs),
            allocator: await proc.command('stats'),
          }) +
          '\n',
      );
    }

    // The compact profile's fixed registry is exhausted before the 32-device tier.
    // Use a live peer so the rejection cannot be confused with an offline integration.
    const excess = await pinnedHttps(boot.staPort, boot.certPem, {
      method: 'POST',
      path: '/api/devices',
      bearer: owner.sessionToken,
      body: admit(25, peers[0].port),
    });
    expect(excess.status).toBe(400);
    expect(excess.body).toEqual({ error: 'device_admission_failed' });
    expect(await admin('status')).toMatchObject({ devices: 24 });
  } finally {
    closeTransport?.();
    await proc.stop();
    await Promise.all(delays.map((peer) => peer.close()));
    await Promise.all(peers.map((peer) => peer.close()));
    await rm(dir, { recursive: true, force: true });
  }
}, 120000);
