/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateMediaUrlTrust, MEDIA_API_PATHS } from '@haus/core/media';
import {
  bytesLEToFloat32,
  HausMediaTransportServer,
  HausWirePacketKind,
  safeFetchMediaResponse,
} from '@haus/media';
import {
  bootIsolatedMediaHub,
  makeObservation,
  makeSineStereoInterleaved,
} from './test-harness.js';

describe('@haus/hub — Intercom HTTP AEC Transport & Hardened SSRF Defenses', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('transmits Intercom audio over HTTP with real far-end AEC reference, ducks active routes, and preserves manual volume changes', async () => {
    const { mediaService, baseUrl } = await bootIsolatedMediaHub(cleanups);
    const peerSecret = 'c'.repeat(64);
    const intercomRx: Float32Array[] = [];
    const peerServer = new HausMediaTransportServer({
      sessionId: 'intercom-rx',
      sharedSecret: peerSecret,
      host: '127.0.0.1',
      port: 0,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          intercomRx.push(bytesLEToFloat32(frame.payload));
        }
      },
    });
    const peerAddr = await peerServer.start();
    cleanups.push(() => peerServer.stop());

    mediaService.ingestDiscoveryObservation(
      makeObservation('hub-peer', 'haus-native', peerAddr.host, peerAddr.port, 'Narnia Test Hub'),
    );
    const dev = mediaService.listReconciledDevices().find((d) => d.name === 'Narnia Test Hub')!;
    mediaService.registerPeerTransportSecret(dev.id, 'intercom-rx', peerSecret);

    const routeRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: 'home-device',
        sourceLabel: 'Background Music',
        destinationDeviceIds: [dev.id],
      }),
    });
    const route = (await routeRes.json()) as { routeId: string };
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeVolume(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ volumePct: 80 }),
    });

    const musicBlock = makeSineStereoInterleaved(300, 1024, 48000);
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routePcm(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        samplesBase64: Buffer.from(musicBlock.buffer).toString('base64'),
        channels: 2,
        ptsUs: 0,
      }),
    });

    const callRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomCalls}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        destinationIds: ['hub:hub-prod-test'],
        mode: 'two-way-full-duplex',
        explicitMicrophoneConsent: true,
      }),
    });
    expect(callRes.status).toBe(201);
    const call = (await callRes.json()) as { callId: string };
    await new Promise((r) => setTimeout(r, 20));
    const overviewDucked = await mediaService.getFullMediaOverview();
    expect(overviewDucked.activeRoutes[0]?.volumePct).toBeLessThan(40);

    const micMono = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
      micMono[i] =
        Math.sin((2 * Math.PI * 800 * i) / 48000) * 0.35 +
        Math.sin((2 * Math.PI * 300 * i) / 48000) * 0.2;
    }
    const audioRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomAudio(call.callId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        samplesBase64: Buffer.from(micMono.buffer).toString('base64'),
      }),
    });
    expect(audioRes.status).toBe(200);
    const audioBody = (await audioRes.json()) as {
      transmitted: boolean;
      deliveredDestinations: number;
    };
    expect(audioBody.transmitted).toBe(true);
    expect(audioBody.deliveredDestinations).toBe(1);

    await fetch(`${baseUrl}${MEDIA_API_PATHS.routeVolume(route.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ volumePct: 65 }),
    });
    await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomStop(call.callId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    await new Promise((r) => setTimeout(r, 20));
    const overviewAfter = await mediaService.getFullMediaOverview();
    expect(overviewAfter.activeRoutes[0]?.volumePct).toBe(65);
  });

  it('blocks SSRF metadata, IPv4-mapped IPv6, URL credentials, internal admin ports, DNS rebinding, and malicious redirects', async () => {
    const strictPolicy = { allowPrivateLan: true, allowLoopback: false, allowLinkLocal: false };
    expect(evaluateMediaUrlTrust('http://169.254.169.254/latest/meta-data/', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('http://[::ffff:169.254.169.254]/meta', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('http://[::ffff:a9fe:a9fe]/meta', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('http://[::ffff:127.0.0.1]:8080/a.wav', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('http://user:pass@192.168.1.50:8080/a.wav', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('file:///etc/passwd', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('http://192.168.1.10:6379/', strictPolicy).allowed).toBe(false);
    expect(evaluateMediaUrlTrust('http://10.0.0.5:2375/containers/json', strictPolicy).allowed).toBe(false);

    await expect(
      safeFetchMediaResponse('http://rebind.local:8080/stream.wav', {
        policy: strictPolicy,
        lookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
        fetchImpl: vi.fn(),
      }),
    ).rejects.toThrow(/media_dns_rebinding_blocked/);

    await expect(
      safeFetchMediaResponse('http://192.168.1.20:8080/start.wav', {
        policy: strictPolicy,
        fetchImpl: vi.fn().mockResolvedValue(
          new Response(null, { status: 302, headers: { location: 'http://192.168.1.20:6379/evil' } }),
        ),
      }),
    ).rejects.toThrow(/blocked_internal_admin_port/);
  });
});
