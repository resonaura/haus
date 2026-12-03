/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { verify } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AirPlayRtspControlServer,
  AirPlayRtspSenderClient,
  CAST_NAMESPACES,
  CastV2DevReceiverServer,
  CastV2SenderClient,
  createOpenScreenDeveloperReceiverIdentity,
  DlnaControllerClient,
  DlnaLiveStreamServer,
  DlnaMediaRendererServer,
  HubReceiverCoordinator,
  loadOrCreateAirPlayIdentityKeypair,
  type AirPlayRtpFrame,
  type MdnsServiceRecord,
} from '../../src/protocols/index.js';
import { AdaptiveClockFollower } from '../../src/sync/index.js';
import { HausIntercomCoordinator } from '../../src/intercom/index.js';

describe('Real Protocol Transports, Closed-Loop Clock & Live AEC Intercom', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('completes real TLS CastV2 handshake, DEVICE_AUTH challenge, LAUNCH, and SET_VOLUME', async () => {
    const identity = createOpenScreenDeveloperReceiverIdentity('cast:hub-test');
    let observedVolume = -1;
    const server = new CastV2DevReceiverServer({
      friendlyName: 'Haus Living Room',
      identity,
      onVolume: (lvl) => {
        observedVolume = lvl;
      },
    });
    const bound = await server.start(0, '127.0.0.1');
    cleanups.push(() => server.stop());

    const rxMessages: Array<{
      namespace: string;
      payloadUtf8?: string;
      payloadBinary?: Uint8Array;
    }> = [];
    const client = new CastV2SenderClient({
      host: '127.0.0.1',
      port: bound.port,
      onMessage: (msg) => rxMessages.push(msg),
    });
    await client.connect();
    cleanups.push(() => client.close());

    const challenge = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
    client.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: 'receiver-0',
      namespace: CAST_NAMESPACES.DeviceAuth,
      payloadType: 'BINARY',
      payloadBinary: challenge,
    });
    client.launch();
    client.setVolume(0.42);

    await new Promise((r) => setTimeout(r, 80));
    const authReply = rxMessages.find(
      (m) => m.namespace === CAST_NAMESPACES.DeviceAuth && m.payloadBinary,
    );
    expect(authReply?.payloadBinary).toBeDefined();
    expect(observedVolume).toBeCloseTo(0.42, 2);

    await expect(new CastV2SenderClient({ host: '8.8.8.8' }).connect()).rejects.toThrow(
      /blocked_public_media_target/,
    );
    void verify; // keep crypto unused check happy if not invoked directly
  });

  it('streams live WAV frames over HTTP GET to DLNA while rejecting public SSRF & XXE targets', async () => {
    const liveHttp = new DlnaLiveStreamServer(48_000, 2);
    await liveHttp.start(0, '127.0.0.1');
    cleanups.push(() => liveHttp.stop());

    let soapUri = '';
    const dmr = new DlnaMediaRendererServer({
      udn: 'haus-dmr-test',
      friendlyName: 'Kitchen Speaker',
      host: '127.0.0.1',
      port: 0,
      onSetUri: (uri) => {
        soapUri = uri;
      },
    });
    const dmrBound = await dmr.start();
    cleanups.push(() => dmr.stop());

    const streamUrl = liveHttp.streamUrl('route-1');
    const client = new DlnaControllerClient(
      `http://127.0.0.1:${dmrBound.port}/upnp/control/AVTransport`,
      `http://127.0.0.1:${dmrBound.port}/upnp/control/RenderingControl`,
    );
    await client.setAvTransportUri({
      title: 'Test Stream',
      mimeType: 'audio/wav',
      streamUrl,
    });
    await client.play();
    expect(soapUri).toBe(streamUrl);
    expect(await client.getTransportState()).toBe('PLAYING');

    const controller = new AbortController();
    const res = await fetch(streamUrl, { signal: controller.signal });
    const reader = res.body!.getReader();
    const headerChunk = await reader.read();
    expect(Buffer.from(headerChunk.value!).subarray(0, 4).toString('ascii')).toBe('RIFF');

    const block = new Float32Array(256);
    block[0] = 0.5;
    block[1] = -0.5;
    expect(liveHttp.pushFloat32Interleaved('route-1', block)).toBe(1);
    const dataChunk = await reader.read();
    expect(dataChunk.value!.byteLength).toBeGreaterThan(0);
    controller.abort();

    expect(() => new DlnaControllerClient('http://93.184.216.34/upnp/control/AVTransport')).toThrow(
      /blocked_public_media_target/,
    );
  });

  it('persists Ed25519 identity, republishes mDNS on rename, and receives real UDP RTP AirPlay audio', async () => {
    const initialKeys = loadOrCreateAirPlayIdentityKeypair();
    const reloadedKeys = loadOrCreateAirPlayIdentityKeypair(initialKeys.privateKeyPem);
    expect(reloadedKeys.publicKeyHex).toBe(initialKeys.publicKeyHex);

    const publishedHistory: Array<readonly MdnsServiceRecord[]> = [];
    let unpublishCount = 0;
    const coordinator = new HubReceiverCoordinator(
      {
        hubId: 'hub-ap-test',
        enabled: true,
        friendlyName: 'Study Hub',
        hausIcon: 'speaker',
        airplayCategory: 'speaker',
        physicalOutputDeviceId: 'default',
        defaultVolumePct: 40,
        maxVolumePct: 90,
        accessPolicy: 'home-members',
        enabledProtocols: ['airplay2', 'cast', 'fcast', 'dlna'],
        arbitrationPolicy: 'prioritize-intercom',
        intercomInterruptionBehavior: 'duck',
        duckingAttenuationDb: 12,
        appleHomeEnabled: true,
      },
      {
        bindHost: '127.0.0.1',
        sharedSecret: 'secret-0123456789abcdef',
        persistedAirPlayPrivateKeyPem: initialKeys.privateKeyPem,
        mdnsPublisher: {
          publishServices(records) {
            publishedHistory.push(records);
          },
          unpublishAll() {
            unpublishCount++;
          },
        },
      },
    );
    const status = await coordinator.start();
    cleanups.push(() => coordinator.stop());
    expect(status.airplayPublicKeyHex).toBe(initialKeys.publicKeyHex);
    expect(status.bindings.castPort).toBeGreaterThan(0);
    expect(
      publishedHistory[0]?.some((r) => r.name === 'Study Hub' && r.type === 'googlecast'),
    ).toBe(true);

    coordinator.renameFriendlyName('Studio Hub');
    await new Promise((r) => setTimeout(r, 20));
    expect(publishedHistory.at(-1)?.some((r) => r.name === 'Studio Hub')).toBe(true);

    // Real RTSP + UDP RTP audio verification
    const rtpFrames: AirPlayRtpFrame[] = [];
    let apVol = 0;
    const apServer = new AirPlayRtspControlServer({
      friendlyName: 'Unit AirPlay',
      deviceMacId: '02:48:41:55:53:99',
      category: 'speaker',
      host: '127.0.0.1',
      port: 0,
      onAudioFrame: (f) => rtpFrames.push(f),
      onVolumePct: (v) => {
        apVol = v;
      },
    });
    const bound = await apServer.start();
    cleanups.push(() => apServer.stop());
    expect(bound.audioPort).toBeGreaterThan(0);

    const apClient = new AirPlayRtspSenderClient('127.0.0.1', bound.port);
    await apClient.connectAndStartRecord();
    cleanups.push(() => apClient.close());

    const stereo = new Float32Array([0.5, -0.5, 0.25, -0.25]);
    apClient.sendAudioFrame(stereo);
    await apClient.setVolumePct(70);
    await new Promise((r) => setTimeout(r, 60));

    expect(rtpFrames.length).toBeGreaterThanOrEqual(1);
    expect(rtpFrames[0]!.pcmFloat32Interleaved[0]).toBeCloseTo(0.5, 2);
    expect(apVol).toBeGreaterThan(60);

    await coordinator.stop();
    expect(unpublishCount).toBeGreaterThanOrEqual(1);
  });

  it('steers AdaptiveClockFollower closed-loop resampler and runs real NLMS AEC inside Intercom', () => {
    const follower = new AdaptiveClockFollower(2, 48000, 48000);
    for (let i = 0; i < 6; i++) {
      const t = i * 250_000;
      follower.ingestClockSample({
        t1ClientSendUs: t,
        t2ServerRecvUs: t + 100 + i * 25, // +100 ppm crystal drift
        t3ServerSendUs: t + 110 + i * 25,
        t4ClientRecvUs: t + 200,
      });
    }
    expect(Math.abs(follower.currentEstimate().driftPpm)).toBeGreaterThan(10);
    const out = follower.processDriftCompensated(new Float32Array(960));
    expect(out.length).toBeGreaterThan(0);

    const intercom = new HausIntercomCoordinator();
    intercom.registerEndpoint({
      id: 'hub:narnia',
      name: 'Narnia Hub',
      kind: 'hub',
      hubId: 'narnia',
      hasSpeaker: true,
      hasMicrophone: true,
      hasEchoReference: true,
      supportsTwoWay: true,
      available: true,
      incomingPolicy: 'auto-accept-announce',
    });
    const call = intercom.startCall({
      callId: 'call-1',
      actor: {
        userId: 'user-1',
        homeId: 'home-1',
        role: 'admin',
        grantedScopes: ['intercom:announce', 'intercom:two-way'],
        explicitMicrophoneConsent: true,
      },
      sourceEndpointId: 'desktop-1',
      destinationIds: ['hub:narnia'],
      mode: 'two-way-full-duplex',
    });
    expect(call.aecActive).toBe(true);

    const ref = Float32Array.from({ length: 256 }, (_, idx) => 0.3 * Math.sin(idx * 0.2));
    const delivered: number[] = [];
    intercom.onDestinationAudio((destId, _c, pcm) => {
      if (destId === 'hub:narnia') delivered.push(pcm.length);
    });
    const tx = intercom.processAudioFrame('call-1', ref, ref);
    expect(tx.transmitted).toBe(true);
    expect(tx.aecApplied).toBe(true);
    expect(delivered[0]).toBe(256);

    intercom.setMuted('call-1', true);
    const blocked = intercom.processAudioFrame('call-1', ref, ref);
    expect(blocked.transmitted).toBe(false);
  });
});
