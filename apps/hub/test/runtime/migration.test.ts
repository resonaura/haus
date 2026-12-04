/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { validateSessionCredentials, type ClientSessionCredentials } from '@haus/core/auth';
import { SecureHttpClient, type HttpFetch } from '@haus/ipc/http';
import { HausWirePacketKind } from '@haus/media';
import { DesktopHubSessionManager, type HubSessionEvent } from '../../../desktop/src/main/hub-session.js';
import { HubSessionChannel } from '../../../desktop/src/main/hub/security/channel.js';
import { openNativeRouteChannel } from '../../../../packages/media/src/system-audio/native-channel.js';
import { createHubService } from '../../src/runtime/application.js';
import { createNestApp } from '../../src/nest.js';
import { HUB_AUTH_SERVICE } from '../../src/auth/tokens.js';
import type { HubAuthService } from '../../src/auth/service.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { makeObservation } from '../media/test-harness.js';

it('upgrades an existing paired desktop session, persists trust, preserves active PCM and rejects later downgrade', async () => {
  const root = await mkdtemp(join(tmpdir(), 'haus-session-migration-'));
  const certFile = join(root, 'cert'), keyFile = join(root, 'key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ed25519', '-keyout', keyFile,
    '-out', certFile, '-noenc', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const cert = await readFile(certFile);
  let port = 0, securePort = 0;
  let auth: HubAuthService | undefined, media: HubMediaService | undefined;
  let legacyResumes = 0;
  const service = createHubService({ env: { HAUS_DATA_DIR: root, PORT: '0',
    HAUS_BIND_ADDRESS: '127.0.0.1', HAUS_TLS_PORT: '0', HAUS_TLS_CERT_FILE: certFile,
    HAUS_TLS_KEY_FILE: keyFile, HAUS_MDNS_ADVERTISE: '0' },
    createApp: async (options) => {
      const app = await createNestApp({ ...options, hubId: 'session-migration' });
      auth = app.get(HUB_AUTH_SERVICE); media = app.get(HubMediaService);
      app.getHttpServer().on('request', (req: { url?: string; socket: { encrypted?: boolean } }) => {
        if (req.url === '/api/auth/resume' && !req.socket.encrypted) legacyResumes++;
      });
      return app;
    }, ready: (_config, bound) => { port = bound; }, secureReady: (bound) => { securePort = bound; },
  });
  const channels: HubSessionChannel[] = [];
  let client: Awaited<ReturnType<typeof openNativeRouteChannel>> | undefined;
  try {
    await service.start();
    if (!auth || !media) throw new Error('fixture_services_missing');
    const identity = auth.getIdentity(), now = Date.now();
    const paired = await auth.pair({ grantId: 'fixture-grant', hubId: identity.hubId, homeId: identity.homeId,
      clientId: 'fixture-existing-client', clientName: 'Existing desktop', clientRole: 'admin', issuedAt: now, expiresAt: now + 60000, revoked: false });
    const base = `http://127.0.0.1:${port}`;
    const fixtureFetch: HttpFetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname !== '127.0.0.1' || ![String(port), String(securePort)].includes(url.port))
        return Promise.reject(new Error('fixture_external_address_refused'));
      return fetch(input, init);
    };
    const original = { ...paired.credentials, hubUrl: base };
    let saved: ClientSessionCredentials = original;
    const events: HubSessionEvent[] = [];
    const store = { assertAvailable() {}, async loadHubSession() { return saved; },
      async saveHubSession(next: ClientSessionCredentials) { saved = JSON.parse(JSON.stringify(next)); },
      async clearHubSession() { throw new Error('migration_must_not_clear_pairing'); } };
    const refused = new HubSessionChannel(fixtureFetch);
    channels.push(refused);
    const first = new DesktopHubSessionManager({ store, channel: refused, emit: (event) => events.push(event) });
    // A failed new certificate handshake retains the existing permitted connection and credentials.
    await expect(first.resume()).resolves.toMatchObject({ sessionId: original.sessionId });
    expect(saved).toMatchObject(original);
    expect(events.at(-1)?.securityMigration).toBe('deferred');

    media.ingestDiscoveryObservation(makeObservation('migration', 'physical', '127.0.0.1', 0, 'Digital migration sink', { homeId: identity.homeId }));
    const device = media.listReconciledDevices()[0];
    if (!device) throw new Error('fixture_sink_missing');
    const sink = join(root, 'pcm.f32'); media.registerPhysicalLoopbackSink(device.id, sink);
    const actor = { userId: original.clientId, homeId: identity.homeId, role: 'admin' as const, grantedScopes: [] };
    const route = await media.startRoute({
      sourceKind: 'client-system-audio',
      sourceLabel: 'Desktop system audio',
      destinationDeviceIds: [device.id],
      actor,
    });
    client = await openNativeRouteChannel({ url: base, token: original.sessionToken, routeId: route.routeId, sampleRate: 48000, channels: 2 });
    const pcm = Buffer.alloc(960 * 8);
    for (let at = 0; at < pcm.length; at += 4) pcm.writeFloatLE(0.25, at);
    const send = async (block: number) => { await client?.sendAsync({ kind: HausWirePacketKind.AudioPcm, flags: 0, ptsUs: BigInt(block * 20000), payload: pcm }); await new Promise((done) => setTimeout(done, 20)); };
    for (let block = 0; block < 5; block++) await send(block);

    const channel = new HubSessionChannel(fixtureFetch, (trust) => new SecureHttpClient({ ...trust, ca: cert })); channels.push(channel);
    const manager = new DesktopHubSessionManager({ store, channel, emit: (event) => events.push(event) });
    await expect(manager.resume()).resolves.toMatchObject({ sessionId: original.sessionId, clientId: original.clientId, homeId: original.homeId });
    expect(saved).toMatchObject({ ...original, hubUrl: `https://127.0.0.1:${securePort}` });
    expect(validateSessionCredentials(saved)?.transportTrust).toMatchObject({ policy: 'hybrid-required' });
    expect(events.at(-1)).toMatchObject({ securityMigration: 'upgraded', security: { negotiatedGroup: 'X25519MLKEM768', resumed: false } });
    expect(saved.sessionToken).toBe(original.sessionToken); expect(saved.refreshToken).toBe(original.refreshToken);
    for (let block = 5; block < 10; block++) await send(block);
    const activeMedia = media;
    await expect.poll(() => activeMedia.getRouteExecutionHandle(route.routeId)?.deliveredSinkFrames[device.id]).toBe(9600);
    client.close(); client = undefined; await media.stopRoute(route.routeId);
    expect((await readFile(sink)).length).toBe(9600 * 8);
    const before = legacyResumes;
    await expect(manager.request(base + '/api/auth/identity')).rejects.toThrow('hub_security_downgrade_rejected');
    channel.close();
    const restartedChannel = new HubSessionChannel(fixtureFetch); channels.push(restartedChannel);
    const restarted = new DesktopHubSessionManager({ store, channel: restartedChannel, emit: (event) => events.push(event) });
    // No fixture CA after restart: fail closed and preserve pairing, never fall back to HTTP.
    await expect(restarted.resume()).resolves.toBeNull();
    expect(legacyResumes).toBe(before);
    expect(saved.transportTrust?.policy).toBe('hybrid-required');
    expect(JSON.stringify(events)).not.toContain(original.sessionToken);
    expect(JSON.stringify(events)).not.toContain(original.refreshToken);
  } finally {
    client?.close(); for (const channel of channels) channel.close();
    await service.stop(); await rm(root, { recursive: true, force: true });
  }
}, 20000);
