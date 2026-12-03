/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  MEDIA_API_PATHS,
  toMediaManagementPath,
  type MediaActorContext,
} from '@haus/core/media';
import {
  bytesLEToFloat32,
  HausMediaTransportServer,
  HausWirePacketKind,
} from '@haus/media';
import { verifyReplacementHausReceiver } from '../../src/cli/migrate-audio.js';
import {
  bootIsolatedMediaHub,
  makeObservation,
  makeSineStereoInterleaved,
  rms,
} from './test-harness.js';

describe('Mandatory Adversarial Regression Matrix (Section 23 — Mutations #6, #9, #10, #13-#17, #20)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('Mutations #6, #10, #13, #17: verifies real sender invocation, Intercom PCM delivery, exact API routes, and honest failed status on unreachable sink', async () => {
    const { mediaService, baseUrl } = await bootIsolatedMediaHub(cleanups);

    // Mutation #13: verify all MEDIA_API_PATHS map cleanly without /api/api duplication and match live NestJS routes
    expect(toMediaManagementPath(MEDIA_API_PATHS.overview)).toBe('media/overview');
    const overviewRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.overview}`, {
      headers: { authorization: 'Bearer admin-tok' },
    });
    expect(overviewRes.status).toBe(200);

    // Mutation #17: route targeting an unreachable closed port MUST report executionStatus: 'failed' (NEVER 'playing')
    mediaService.ingestDiscoveryObservation(
      makeObservation('dead-spk', 'haus-native', '127.0.0.1', 1, 'Dead Speaker'),
    );
    const deadDev = mediaService.listReconciledDevices().find((d) => d.name === 'Dead Speaker')!;
    const failedRouteRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: 'home-device',
        sourceLabel: 'Should Fail Honestly',
        destinationDeviceIds: [deadDev.id],
      }),
    });
    const failedRoute = (await failedRouteRes.json()) as {
      executionStatus: string;
      state: string;
    };
    expect(failedRoute.executionStatus).toBe('failed');
    expect(failedRoute.state).not.toBe('playing');

    // Mutation #6 & #10: real Haus-native sink receives non-silent PCM for both media route and Intercom uplink
    const secret = 'f'.repeat(64);
    const rxRoute: Float32Array[] = [];
    const srv = new HausMediaTransportServer({
      sessionId: 'mut6-rx',
      sharedSecret: secret,
      host: '127.0.0.1',
      port: 0,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) rxRoute.push(bytesLEToFloat32(f.payload));
      },
    });
    const addr = await srv.start();
    cleanups.push(() => srv.stop());

    mediaService.ingestDiscoveryObservation(
      makeObservation('live-spk', 'haus-native', addr.host, addr.port, 'Narnia Test Hub'),
    );
    const liveDev = mediaService.listReconciledDevices().find((d) => d.name === 'Narnia Test Hub')!;
    mediaService.registerPeerTransportSecret(liveDev.id, 'mut6-rx', secret);

    const okRouteRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.routes}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceKind: 'home-device',
        sourceLabel: 'Real Audio Route',
        destinationDeviceIds: [liveDev.id],
      }),
    });
    const okRoute = (await okRouteRes.json()) as { routeId: string };
    const tone = makeSineStereoInterleaved(440, 2400, 48_000);
    await fetch(`${baseUrl}${MEDIA_API_PATHS.routePcm(okRoute.routeId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        samplesBase64: Buffer.from(tone.buffer).toString('base64'),
        channels: 2,
        ptsUs: 0,
      }),
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(rxRoute.length).toBeGreaterThan(0);
    expect(rms(rxRoute[0]!)).toBeGreaterThan(0.2);

    // Intercom uplink actually transmits audio (not just state mutation)
    const callRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomCalls}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        destinationIds: ['hub:hub-prod-test'],
        mode: 'two-way-full-duplex',
        explicitMicrophoneConsent: true,
      }),
    });
    const call = (await callRes.json()) as { callId: string };
    const voice = new Float32Array(512).fill(0.3);
    const audioRes = await fetch(`${baseUrl}${MEDIA_API_PATHS.intercomAudio(call.callId)}`, {
      method: 'POST',
      headers: { authorization: 'Bearer admin-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ samplesBase64: Buffer.from(voice.buffer).toString('base64') }),
    });
    const audio = (await audioRes.json()) as { transmitted: boolean; deliveredDestinations: number };
    expect(audio.transmitted).toBe(true);
    expect(audio.deliveredDestinations).toBeGreaterThanOrEqual(1);
  });

  it('Mutation #9: external camera talkback fails on empty/un-decodable WebM instead of faking success', async () => {
    const { baseUrl } = await bootIsolatedMediaHub(cleanups, {
      prefsValue: {
        cameraTalkbackTargets: {
          'camera.narnia_door': {
            cameraEntityId: 'camera.narnia_door',
            mode: 'haus-hub',
            targetHubId: 'hub-prod-test',
            cameraMicAuthorized: false,
            speakerVolumePct: 70,
          },
        },
      },
    });
    const badRes = await fetch(`${baseUrl}/api/cameras/camera.narnia_door/talk`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer admin-tok',
        'content-type': 'audio/webm;codecs=opus',
      },
      body: Buffer.from('not-valid-webm-audio'),
    });
    expect(badRes.status).toBeGreaterThanOrEqual(400);
  });

  it('Mutation #14: forged x-haus-role: admin header cannot elevate guest permissions', async () => {
    const { authService, baseUrl } = await bootIsolatedMediaHub(cleanups);
    authService.registerToken('guest-tok', {
      clientId: 'client-guest-1',
      clientRole: 'guest',
      clientName: 'Guest Phone',
    });
    const res = await fetch(`${baseUrl}${MEDIA_API_PATHS.receiver}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer guest-tok',
        'x-haus-role': 'admin',
        'x-haus-user-id': 'forged-admin',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        hubId: 'hub-prod-test',
        enabled: true,
        friendlyName: 'Hijacked Hub',
        hausIcon: 'speaker',
        airplayCategory: 'speaker',
        physicalOutputDeviceId: 'default',
        defaultVolumePct: 50,
        maxVolumePct: 100,
        accessPolicy: 'home-members',
        enabledProtocols: ['airplay2'],
        arbitrationPolicy: 'replace',
        intercomInterruptionBehavior: 'duck',
        duckingAttenuationDb: -12,
        appleHomeEnabled: false,
      }),
    });
    expect(res.status).toBe(403);
  });

  it('Mutation #16 (CLI functional probe): verifyReplacementHausReceiver fails when port is open/HTTP 200 but AirPlay RTSP protocol probe fails', async () => {
    const ok = await verifyReplacementHausReceiver({
      targetLabel: 'fake-healthy-host',
      exec: async (cmd) => {
        if (cmd.includes('systemctl is-active')) return { exitCode: 0, stdout: 'active\n', stderr: '' };
        if (cmd.includes('/api/status')) return { exitCode: 0, stdout: 'healthy\n', stderr: '' };
        // Real RTSP media-plane probe fails!
        return { exitCode: 1, stdout: '', stderr: 'connection refused' };
      },
    });
    expect(ok).toBe(false);
  });

  it('Mutation #20: nearby device stays client-local and requires explicit authorization before playback', async () => {
    const { mediaService } = await bootIsolatedMediaHub(cleanups);
    mediaService.ingestDiscoveryObservation(
      makeObservation('nearby-1', 'fcast', '192.168.77.20', 46899, 'Cafe Speaker', {
        observerKind: 'client',
        observerId: 'macbook-1',
        homeId: undefined,
        networkId: 'cafe-wifi',
      }),
    );
    const nearby = mediaService.listReconciledDevices().find((d) => d.name === 'Cafe Speaker')!;
    expect(nearby.scope).toBe('client-local');
    expect(nearby.homeId).toBeUndefined();

    const actorWithoutNearbyApproval: MediaActorContext = {
      userId: 'u-member',
      role: 'member',
      homeId: 'home-alpha',
      grantedScopes: ['media:play'],
    };
    await expect(
      mediaService.startRoute({
        actor: actorWithoutNearbyApproval,
        sourceKind: 'home-device',
        sourceLabel: 'Unauthorized Nearby',
        destinationDeviceIds: [nearby.id],
      }),
    ).rejects.toThrow(/nearby_destination_requires_explicit_authorization/);
  });
});
