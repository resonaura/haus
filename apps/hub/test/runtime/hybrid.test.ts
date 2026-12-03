/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MEDIA_API_PATHS } from '@haus/core/media';
import { connectSecureChannel } from '@haus/ipc/tls';
import { HausWirePacketKind } from '@haus/media';
import { openNativeRouteChannel } from '../../../../packages/media/src/system-audio/native-channel.js';
import { createHubService } from '../../src/runtime/application.js';
import { createNestApp } from '../../src/nest.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { makeObservation } from '../media/test-harness.js';

it('preserves one real Hub identity/session across parallel hybrid HTTPS and legacy recovery, including native PCM rekey', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-hybrid-runtime-'));
  const certFile = join(root, 'cert'), keyFile = join(root, 'key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ed25519', '-keyout', keyFile,
    '-out', certFile, '-noenc', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const cert = await readFile(certFile);
  let legacyPort = 0, securePort = 0;
  let media: HubMediaService | undefined;
  const service = createHubService({ env: { HAUS_DATA_DIR: root, PORT: '0',
    HAUS_BIND_ADDRESS: '127.0.0.1', HAUS_TLS_PORT: '0', HAUS_TLS_CERT_FILE: certFile,
    HAUS_TLS_KEY_FILE: keyFile, HAUS_MDNS_ADVERTISE: '0' },
    createApp: async (options) => {
      const app = await createNestApp({ ...options, apiToken: 'hybrid-fixture-token', hubId: 'hybrid-fixture' });
      media = app.get(HubMediaService);
      return app;
    }, ready: (_config, port) => { legacyPort = port; }, secureReady: (port) => { securePort = port; },
  });
  let client: Awaited<ReturnType<typeof openNativeRouteChannel>> | undefined;
  try {
    await service.start();
    if (!media) throw new Error('media_not_composed');
    const base = `http://127.0.0.1:${legacyPort}`;
    const token = 'hybrid-fixture-token';
    const before = await fetch(base + '/api/auth/identity').then((r) => r.json());
    const tls = await connectSecureChannel({ host: '127.0.0.1', port: securePort, ca: cert });
    expect(tls.security).toMatchObject({ keyEstablishment: 'hybrid', negotiatedGroup: 'X25519MLKEM768', resumed: false });
    tls.socket.destroy();
    media.ingestDiscoveryObservation(makeObservation('hybrid', 'physical', '127.0.0.1', 0, 'Digital hybrid sink'));
    const dev = media.listReconciledDevices()[0];
    if (!dev) throw new Error('digital_sink_missing');
    media.registerPhysicalLoopbackSink(dev.id, join(root, 'output.f32'));
    const start = await fetch(base + MEDIA_API_PATHS.routes, { method: 'POST', headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json',
    }, body: JSON.stringify({ sourceKind: 'client-system-audio', destinationDeviceIds: [dev.id] }) });
    expect(start.status).toBe(201);
    const route: { routeId: string } = await start.json();
    client = await openNativeRouteChannel({ url: `https://127.0.0.1:${securePort}`, token,
      routeId: route.routeId, sampleRate: 48000, channels: 2, ca: cert });
    const pcm = Buffer.alloc(960 * 8);
    for (let i = 0; i < pcm.length; i += 4) pcm.writeFloatLE(0.25, i);
    for (let block = 0; block < 10; block++) {
      if (block === 5) expect(client.rekey()).toBe(1);
      await client.sendAsync({ kind: HausWirePacketKind.AudioPcm, flags: 0, ptsUs: BigInt(block * 20000), payload: pcm });
      await new Promise((done) => setTimeout(done, 20));
    }
    const liveMedia = media;
    await expect.poll(() => liveMedia.getRouteExecutionHandle(route.routeId)?.deliveredSinkFrames[dev.id]).toBe(9600);
    await expect(connectSecureChannel({ host: '127.0.0.1', port: securePort, ca: cert,
      expectedFingerprint256: 'changed' })).rejects.toThrow('peer_identity_changed');
    expect((await fetch(base + MEDIA_API_PATHS.overview, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
    expect(await fetch(base + '/api/auth/identity').then((r) => r.json())).toEqual(before);
    client.close(); client = undefined;
    await media.stopRoute(route.routeId);
    const out = await readFile(join(root, 'output.f32'));
    expect(out.length).toBe(9600 * 8);
    for (let offset = 0; offset < out.length; offset += 4) expect(Math.abs(out.readFloatLE(offset))).toBeLessThan(0.01);
  } finally {
    client?.close();
    await service.stop();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);
