/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { connect, type TLSSocket } from 'node:tls';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { embeddedRequest, startEmbeddedPairing, finishEmbeddedPairing } from '@haus/core/hub';
import { openEmbedded } from '../../src/hub/security/embedded.js';
import {
  NanoProcess,
  ensureNanoTlsServerBinary,
  pinnedHttps,
  startMockLanDevices,
} from './nano-slice-harness.js';

// This measures host OpenSSL and the portable compact ABI, never mbedTLS or MCU heap.
it('bounds compact TLS, snapshot and reconnect bursts during autonomous control', async () => {
  const bin = ensureNanoTlsServerBinary(true);
  const dir = await mkdtemp(join(tmpdir(), 'haus-capacity-'));
  const { proc, boot } = await NanoProcess.spawn(bin, join(dir, 'flash'));
  const lan = await startMockLanDevices();
  const sockets: TLSSocket[] = [];
  const hold = () =>
    new Promise<void>((resolve, reject) => {
      const socket = connect({
        host: '127.0.0.1',
        port: boot.staPort,
        ca: boot.certPem,
        rejectUnauthorized: true,
      });
      socket.once('error', reject);
      socket.once('secureConnect', () => {
        sockets.push(socket);
        resolve();
      });
    });
  const stats = () => proc.command('stats');
  try {
    await hold();
    sockets.pop()?.destroy();
    await expect.poll(async () => (await stats()).active).toBe(0);
    const initial = await stats();
    const growth: number[] = [];
    for (let count = 1; count <= 4; count++) {
      await hold();
      const sample = await stats();
      expect(sample.active).toBe(count);
      growth.push(Number(sample.heapBytes) - Number(initial.heapBytes));
    }
    await expect(hold()).rejects.toThrow();
    expect(await stats()).toMatchObject({ active: 4, peak: 4, rejected: 1 });
    sockets.forEach((socket) => socket.destroy());
    await expect.poll(async () => (await stats()).active).toBe(0);

    const origin = 'https://127.0.0.1:' + boot.staPort;
    const { transport, hub } = await openEmbedded(origin, boot.tlsFingerprint);
    const request = embeddedRequest(transport.fetch, origin);
    const claim = await startEmbeddedPairing(request, hub, 'Owner');
    const owner = await finishEmbeddedPairing(request, claim, 'owner', boot.setupPop);
    const admin = (path: string, body?: Record<string, unknown>) =>
      request('/api/' + path, body, owner.sessionToken);
    const writeConfig = async (path: string, body: Record<string, unknown>) => {
      const heads = (await admin('sync/heads')) as { configRevision: string };
      return admin(path + '?ifConfig=' + heads.configRevision, body);
    };
    const tokens = [owner.sessionToken];
    for (let i = 1; i < 8; i++) {
      const challenge = await startEmbeddedPairing(request, hub, 'Peer ' + i);
      const { challengeCode } = (await admin('auth/pairing-requests/approve', {
        sessionId: challenge.sessionId,
        role: 'member',
      })) as { challengeCode: string };
      const member = await finishEmbeddedPairing(request, challenge, 'peer-' + i, challengeCode);
      tokens.push(member.sessionToken);
    }
    expect(new Set(tokens).size).toBe(8);
    await admin('devices', {
      protocol: 'wled',
      host: '127.0.0.1',
      port: lan.port,
      stableId: 'led',
      name: 'LED',
    });
    await writeConfig('scenes', {
      id: 1,
      name: 'Evening',
      members: [{ endpointId: '1', targetState: { on_off: true } }],
    });
    await writeConfig('automations', { id: 1, triggerEndpointId: 1, triggerTo: 0, sceneId: 1 });
    const snap = '/api/sync/snapshot?stream=config&limit=20';
    const cursor = ((await admin('sync/snapshot?stream=config&limit=20')) as { cursor: string })
      .cursor;
    expect(cursor).toBeTruthy();
    await writeConfig('rooms', { id: 'new', name: 'Study' });
    const delta = '/api/sync/changes?stream=config&cursor=' + encodeURIComponent(cursor);
    const report = [];
    // Width 16 models two concurrent requests from each of the eight identities.
    for (const width of [1, 2, 4, 8, 16]) {
      const rejectedBefore = Number((await stats()).rejected);
      const times: number[] = [];
      const sizes = new Set<number>();
      let errors = 0;
      for (let wave = 0; wave < 100; wave++) {
        if (wave % 10 === 0) {
          await admin('devices/1/command?async=1', { command: 'turn_off' });
          await admin('scenes/1/activate?async=1', {});
          await proc.command('tick 100');
        }
        await Promise.all(
          Array.from({ length: width }, async (_, i) => {
            const start = performance.now();
            const result = await pinnedHttps(boot.staPort, boot.certPem, {
              path: wave % 2 ? snap : delta,
              bearer: tokens[i % tokens.length],
            }).catch(() => null);
            if (!result) {
              errors++;
              return;
            }
            expect(result.status).toBe(200);
            if (!(wave % 2)) expect(JSON.stringify(result.body)).toContain('Study');
            times.push(performance.now() - start);
            sizes.add(Buffer.byteLength(JSON.stringify(result.body)));
          }),
        );
      }
      times.sort((a, b) => a - b);
      const ms = [50, 95, 99].map((p) =>
        Number(times[Math.ceil((times.length * p) / 100) - 1]?.toFixed(2)),
      );
      report.push({ width, ok: times.length, errors, ms, bytes: [...sizes] });
      expect(times.length).toBeGreaterThan(0);
      if (width <= 4) expect(errors).toBe(0);
      // A network or authentication failure must never be counted as load shedding.
      expect(Number((await stats()).rejected) - rejectedBefore).toBe(errors);
    }
    await expect.poll(async () => (await stats()).active).toBe(0);
    const final = await stats();
    expect(final.peak).toBe(4);
    expect(await admin('status')).toBeTruthy();
    expect(lan.state.wledOn).toBe(true);
    process.stdout.write(
      'compact OpenSSL ' + JSON.stringify({ growth, initial, final, report }) + '\n',
    );
    transport.close();
  } finally {
    sockets.forEach((socket) => socket.destroy());
    await proc.stop();
    await lan.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 180000);
