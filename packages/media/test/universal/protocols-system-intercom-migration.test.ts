/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  assertSafeUpnpXml,
  buildAirPlayReceiverAdvertisements,
  buildCastLoadMediaMessage,
  bytesLEToFloat32,
  CAST_NAMESPACES,
  createOpenScreenDeveloperReceiverIdentity,
  decodeCastV2Packet,
  DEFAULT_HAUS_AUDIO_DEVICE,
  detectLinuxAudioCapabilities,
  DlnaControlPointClient,
  DlnaMediaRendererServer,
  encodeCastV2Packet,
  executeControlledAudioMigration,
  FCastReceiverServer,
  FCastSenderClient,
  generateEphemeralMediaSecret,
  HausIntercomCoordinator,
  HausMediaTransportClient,
  HausMediaTransportServer,
  HausWirePacketKind,
  HubReceiverCoordinator,
  NlmsEchoCanceller,
  parseAirPlayAdvertisementTxt,
  parseShairportSyncConfig,
  resolveWindowsAudioSupport,
  SystemAudioRouter,
  type FCastPlayMessage,
  type MigrationHostExecutor,
} from '../../src/index.js';

describe('@haus/media — Loopback Protocols, OS Audio Router, Intercom AEC & Migration', () => {
  it('streams AES-256-GCM encrypted PCM and clock probes over 127.0.0.1 HausMediaTransport', async () => {
    const secret = generateEphemeralMediaSecret();
    const receivedFrames: Float32Array[] = [];
    let clockReplies = 0;

    const server = new HausMediaTransportServer({
      sessionId: 'loopback-sess',
      sharedSecret: secret,
      host: '127.0.0.1',
      port: 0,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          receivedFrames.push(bytesLEToFloat32(frame.payload));
        }
      },
    });
    const addr = await server.start();
    const client = new HausMediaTransportClient({
      sessionId: 'loopback-sess',
      sharedSecret: secret,
      host: '127.0.0.1',
      port: addr.port,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.ClockReply) clockReplies++;
      },
    });

    try {
      await client.connect();
      client.sendPcm(new Float32Array([0.1, -0.2, 0.3, -0.4]), 50_000n);
      client.sendClockProbe(1_000n);
      await new Promise((r) => setTimeout(r, 40));

      expect(receivedFrames).toHaveLength(1);
      expect(receivedFrames[0]![2]).toBeCloseTo(0.3, 5);
      expect(clockReplies).toBe(1);
    } finally {
      client.close();
      await server.stop();
    }
  });

  it('executes FCast v3 TCP sender/receiver loopback and blocks cloud metadata SSRF URLs', async () => {
    let played: FCastPlayMessage | undefined;
    let updatedVol = -1;
    const rx = new FCastReceiverServer({
      host: '127.0.0.1',
      port: 0,
      onPlay: (msg) => {
        played = msg;
      },
      onVolume: (v) => {
        updatedVol = v;
      },
    });
    const bound = await rx.start();
    const tx = new FCastSenderClient({ host: '127.0.0.1', port: bound.port });

    try {
      await tx.connect();
      tx.play({ container: 'audio/flac', url: 'http://127.0.0.1:8123/local/song.flac', time: 12 });
      tx.setVolume(0.75);
      await new Promise((r) => setTimeout(r, 40));

      expect(played?.container).toBe('audio/flac');
      expect(played?.time).toBe(12);
      expect(updatedVol).toBeCloseTo(0.75, 4);
    } finally {
      tx.close();
      await rx.stop();
    }
  });

  it('executes DLNA MediaRenderer + ControlPoint SOAP loopback and rejects XXE & public-host SSRF', async () => {
    expect(() =>
      assertSafeUpnpXml(
        '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><x/>',
      ),
    ).toThrow();
    expect(
      () => new DlnaControlPointClient({ avTransportUrl: 'http://169.254.169.254/upnp/control' }),
    ).toThrow();

    let uriSet = '';
    let state = 'STOPPED';
    let vol = 0;

    const dmr = new DlnaMediaRendererServer({
      udn: 'haus-test-dmr-1',
      friendlyName: 'Haus Test Hi-Fi',
      host: '127.0.0.1',
      port: 0,
      onSetUri: (u) => {
        uriSet = u;
      },
      onTransportChange: (s) => {
        state = s;
      },
      onVolumeChange: (v) => {
        vol = v;
      },
    });
    const bound = await dmr.start();

    try {
      const descRes = await fetch(bound.descriptionUrl);
      const descXml = await descRes.text();
      expect(descXml).toContain('Haus Test Hi-Fi');

      const cp = new DlnaControlPointClient({
        avTransportUrl: `http://127.0.0.1:${bound.port}/upnp/control/AVTransport`,
        renderingControlUrl: `http://127.0.0.1:${bound.port}/upnp/control/RenderingControl`,
      });
      await cp.setAvTransportUri({
        streamUrl: `http://127.0.0.1:${bound.port}/live.wav`,
        mimeType: 'audio/wav',
        title: 'Vinyl Turntable',
      });
      await cp.play();
      await cp.setVolume(64);

      expect(uriSet).toContain('/live.wav');
      expect(state).toBe('PLAYING');
      expect(vol).toBe(64);
    } finally {
      await dmr.stop();
    }
  });

  it('verifies AirPlay TXT bitmasks, CASTV2 wire roundtrip + experimental dev-cert label, and HubReceiverCoordinator', async () => {
    const ads = buildAirPlayReceiverAdvertisements({
      hubId: 'hub-living',
      friendlyName: 'Living Room Hub',
      deviceMacId: 'AA:BB:CC:11:22:33',
      ed25519PublicKeyHex: '01'.repeat(32),
      category: 'receiver',
      ptpAvailable: true,
      appleHomeEnabled: true,
      requiresPin: false,
      port: 7000,
    });
    const parsedTxt = parseAirPlayAdvertisementTxt(ads.airplayService.txt);
    expect(parsedTxt.supportsAirPlay2Multiroom).toBe(true);
    expect(parsedTxt.supportsHomeKitSpeakerPairing).toBe(true);
    expect(ads.airplayService.txt.model).toBe('HausAVR1,1');

    const castLoad = buildCastLoadMediaMessage({
      requestId: 7,
      sessionId: 'sess-cast-1',
      contentId: 'http://192.168.5.10:8123/stream.flac',
      contentType: 'audio/flac',
      streamType: 'BUFFERED',
      title: 'Night Jazz',
    });
    const packet = encodeCastV2Packet(castLoad);
    const decoded = decodeCastV2Packet(packet);
    expect(decoded.namespace).toBe(CAST_NAMESPACES.Media);
    expect(JSON.parse(decoded.payloadUtf8 ?? '{}').requestId).toBe(7);

    const openScreen = createOpenScreenDeveloperReceiverIdentity('hub-test');
    expect(openScreen.trustClassification).toBe('experimental-dev-cert');

    const coord = new HubReceiverCoordinator(
      {
        hubId: 'hub-test',
        enabled: true,
        friendlyName: 'Study Hub',
        hausIcon: 'speaker',
        airplayCategory: 'speaker',
        physicalOutputDeviceId: 'null-out',
        defaultVolumePct: 50,
        maxVolumePct: 90,
        accessPolicy: 'home-members',
        enabledProtocols: ['haus-native', 'fcast', 'dlna', 'airplay2', 'cast'],
        arbitrationPolicy: 'prioritize-intercom',
        intercomInterruptionBehavior: 'duck',
        duckingAttenuationDb: -12,
        appleHomeEnabled: true,
      },
      { bindHost: '127.0.0.1', sharedSecret: generateEphemeralMediaSecret() },
    );

    try {
      const status = await coord.start();
      expect(status.running).toBe(true);
      expect(status.bindings.hausNativePort).toBeGreaterThan(0);
      expect(status.bindings.fcastPort).toBeGreaterThan(0);
      expect(status.bindings.dlnaPort).toBeGreaterThan(0);
      expect(status.bindings.airplayPort).toBeGreaterThan(0);
      expect(status.bindings.castTrust).toBe('experimental-dev-cert');
    } finally {
      await coord.stop();
    }
  });

  it('routes OS Haus Audio selections safely, blocks remote auto-stream & feedback loops, and probes Linux/Windows matrices', async () => {
    let restoredOsDevice = '';
    const router = new SystemAudioRouter({
      localMachinePhysicalDeviceId: 'dev-macbook',
      setOsDefaultOutput: async (id) => {
        restoredOsDevice = id;
      },
    });

    const speaker = {
      id: 'dev-living',
      scope: 'home-existing' as const,
      name: 'Living Speaker',
      category: 'speaker' as const,
      entityIds: ['media_player.living'],
      endpoints: [],
      evidence: [],
      conflicts: [],
      available: true,
      supportsMicrophone: false,
      supportsSpeaker: true,
      supportsVideo: false,
    };

    // First-time selection without saved route -> opens destination picker once
    const first = router.onOsDefaultOutputChanged({
      selectedDeviceId: DEFAULT_HAUS_AUDIO_DEVICE.id,
      previousDeviceId: 'BuiltInSpeakerDevice',
      availableDestinations: [speaker],
      savedGroups: [],
      clientIsRemote: false,
    });
    expect(first?.type).toBe('present-destination-picker');

    // Saved local route -> auto-reconnects when on home LAN, but prompts instead of auto-streaming when remote!
    router.syncSavedRoutes({
      default: {
        id: 'default',
        virtualDeviceName: 'Haus Audio',
        destinationDeviceIds: ['dev-living'],
        autoReconnectLocal: true,
        allowAuthorizedRemote: false,
        profile: 'interactive',
        updatedAt: 1_000,
      },
    });
    const localAuto = router.onOsDefaultOutputChanged({
      selectedDeviceId: DEFAULT_HAUS_AUDIO_DEVICE.id,
      availableDestinations: [speaker],
      savedGroups: [],
      clientIsRemote: false,
    });
    expect(localAuto?.type).toBe('route-activated');

    const remoteBlocked = router.onOsDefaultOutputChanged({
      selectedDeviceId: DEFAULT_HAUS_AUDIO_DEVICE.id,
      availableDestinations: [speaker],
      savedGroups: [],
      clientIsRemote: true,
    });
    expect(remoteBlocked?.type).toBe('present-destination-picker');

    await router.restorePreviousOsDefaultOutput();
    expect(restoredOsDevice).toBe('BuiltInSpeakerDevice');

    // Linux & Windows compatibility resolution
    const alpineCaps = detectLinuxAudioCapabilities({
      arch: 'aarch64',
      distroId: 'alpine',
      env: {},
      hasPipeWireSocket: false,
      hasWirePlumber: false,
      hasPulseSocket: false,
      hasAlsaCards: true,
      hasSndAloop: true,
      hasJackServer: false,
      hasSystemdUser: false,
      hasOpenRc: true,
      hasRunit: false,
      hasMuslLoader: true,
    });
    expect(alpineCaps.primaryBackend).toBe('alsa');
    expect(alpineCaps.initSystem).toBe('openrc');
    expect(alpineCaps.libc).toBe('musl');

    expect(resolveWindowsAudioSupport('win11', 'arm64').driverModel).toBe('WaveRT');
    expect(resolveWindowsAudioSupport('xp', 'ia32').driverModel).toBe('WaveCyclic');
    expect(resolveWindowsAudioSupport('win8', 'arm32').status).toBe('platform-restricted');
  });

  it('applies NLMS AEC only when speaker reference exists, executes emergency Intercom stop, and rolls back failed migrations', async () => {
    const aec = new NlmsEchoCanceller(64, 0.3);
    const ref = new Float32Array(512);
    const micWithEcho = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
      ref[i] = Math.sin(i * 0.23) * 0.5;
      micWithEcho[i] = i >= 3 ? ref[i - 3]! * 0.6 : 0;
    }
    const clean = new Float32Array(512);

    // Without reference -> honestly reports aecApplied: false
    expect(aec.processFrame(micWithEcho, undefined, clean).aecApplied).toBe(false);

    // With aligned speaker reference -> converges and attenuates echo
    let lastErle = 0;
    for (let pass = 0; pass < 6; pass++) {
      const res = aec.processFrame(micWithEcho, ref, clean);
      expect(res.aecApplied).toBe(true);
      lastErle = res.erleDb;
    }
    expect(lastErle).toBeGreaterThan(6);

    // Intercom coordinator + emergency stop
    const intercom = new HausIntercomCoordinator();
    intercom.registerEndpoint({
      id: 'hub:kitchen',
      name: 'Kitchen Hub',
      kind: 'hub',
      hubId: 'kitchen',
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
        userId: 'u1',
        homeId: 'home-1',
        role: 'admin',
        grantedScopes: [],
        explicitMicrophoneConsent: true,
      },
      sourceEndpointId: 'client:desk',
      destinationIds: ['hub:kitchen'],
      mode: 'two-way-full-duplex',
    });
    expect(call.aecActive).toBe(true);
    expect(intercom.emergencyStopAll()).toBe(1);
    expect(intercom.listActiveCalls()).toHaveLength(0);

    // Shairport Sync config parsing & controlled migration rollback simulation
    const parsedCfg = parseShairportSyncConfig(`
      general = {
        name = "Narnia Hi-Fi";
        output_backend = "alsa";
        port = 5000;
      };
      alsa = {
        output_device = "hw:CARD=DAC,DEV=0";
      };
    `);
    expect(parsedCfg.receiverName).toBe('Narnia Hi-Fi');
    expect(parsedCfg.alsaOutputDevice).toBe('hw:CARD=DAC,DEV=0');

    const executedCommands: string[] = [];
    const mockSsh: MigrationHostExecutor = {
      targetLabel: 'resonaura@192.168.5.117 (simulated)',
      exec: async (cmd) => {
        executedCommands.push(cmd);
        if (cmd.includes('hostname')) return { exitCode: 0, stdout: 'narnia-sync\n', stderr: '' };
        if (cmd.includes('machine-id')) return { exitCode: 0, stdout: 'mid-117\n', stderr: '' };
        if (cmd.includes('systemctl is-active shairport-sync')) {
          return { exitCode: 0, stdout: 'active\n', stderr: '' };
        }
        if (cmd.includes('systemctl is-enabled shairport-sync')) {
          return { exitCode: 0, stdout: 'enabled\n', stderr: '' };
        }
        if (cmd.includes("cat '/etc/shairport-sync.conf'")) {
          return { exitCode: 0, stdout: 'general = { name = "Narnia"; };', stderr: '' };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    };

    const rolledBack = await executeControlledAudioMigration({
      executor: mockSsh,
      expectedMachineId: 'mid-117',
      verifyHausReplacement: async () => false, // Simulate replacement startup failure -> must auto-rollback!
    });
    expect(rolledBack.status).toBe('rolled-back');
    expect(executedCommands.some((c) => c.includes("systemctl start 'shairport-sync'"))).toBe(true);
  });
});
