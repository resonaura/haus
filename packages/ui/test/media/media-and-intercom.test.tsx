/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AcousticCalibrationWizard,
  BluetoothAudioPanel,
  CameraTalkbackDestinationCard,
  clearMediaMeterEvent,
  ingestHubMediaMetersStateChanges,
  MediaMeterLeaf,
  MediaSyncStatusBar,
  NowPlayingPillBar,
  SurroundStageEditor,
  UniversalMediaWorkspace,
} from '../../src/components/index.js';

const SAMPLE_DEVICES = [
  {
    id: 'dev-living',
    scope: 'home-existing' as const,
    name: 'Living Room Hi-Fi',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'receiver' as const,
    preferredProtocol: 'haus-native' as const,
    entityIds: ['media_player.living_hifi'],
    endpoints: [
      {
        endpointId: 'ep-1',
        physicalDeviceId: 'dev-living',
        protocol: 'haus-native' as const,
        displayName: 'Living Room Hi-Fi',
        scope: 'home-existing' as const,
        addresses: ['127.0.0.1'],
        port: 46900,
        discoveringHubIds: ['hub-1'],
        clientObserverIds: [],
        networkIds: ['net-1'],
        reachable: true,
        lastSeenAt: 1000,
        expiresAt: 61000,
        trustClassification: 'production' as const,
      },
      {
        endpointId: 'ep-2',
        physicalDeviceId: 'dev-living',
        protocol: 'airplay2' as const,
        displayName: 'Living Room AirPlay',
        scope: 'home-existing' as const,
        addresses: ['127.0.0.1'],
        port: 7000,
        discoveringHubIds: ['hub-1'],
        clientObserverIds: [],
        networkIds: ['net-1'],
        reachable: true,
        lastSeenAt: 1000,
        expiresAt: 61000,
        trustClassification: 'production' as const,
      },
    ],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'dev-nearby-tv',
    scope: 'client-local' as const,
    name: 'Hotel Suite TV',
    category: 'tv' as const,
    preferredProtocol: 'airplay2' as const,
    entityIds: [],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: true,
  },
];

const SAMPLE_SESSION = {
  sessionId: 'sess-1',
  authoritativeSource: 'haus-session' as const,
  state: 'playing' as const,
  mediaType: 'music' as const,
  title: 'clair de lune',
  artist: 'Claude Debussy',
  durationSec: 300,
  positionSec: 75,
  positionUpdatedAtMs: 1_000,
  volumePct: 58,
  muted: false,
  destinationDeviceIds: ['dev-living'],
  destinationNames: ['Living Room Hi-Fi'],
  roomName: 'Living Room',
  activeProtocol: 'haus-native' as const,
  supportedControls: {
    playPause: true,
    stop: true,
    next: true,
    previous: true,
    seek: true,
    volume: true,
    mute: true,
    selectSource: false,
    group: true,
  },
  routeHealth: 'healthy' as const,
};

describe('@haus/ui — Universal Media, 7.1.4 Surround Stage, Receivers, Intercom & Camera Talkback', () => {
  it('renders NowPlayingPillBar and UniversalMediaWorkspace across Now Playing, Destinations (Home vs Nearby), Receivers, and Intercom', () => {
    const pillHtml = renderToStaticMarkup(<NowPlayingPillBar session={SAMPLE_SESSION} />);
    expect(pillHtml).toContain('clair de lune');
    expect(pillHtml).toContain('Living Room Hi-Fi');

    const offPillHtml = renderToStaticMarkup(
      <NowPlayingPillBar session={{ ...SAMPLE_SESSION, state: 'off' }} />,
    );
    expect(offPillHtml).toBe('');

    const offWorkspaceHtml = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="now-playing"
        nowPlayingSessions={[
          { ...SAMPLE_SESSION, state: 'standby' },
          { ...SAMPLE_SESSION, sessionId: 'sess-off', state: 'off' },
        ]}
        devices={SAMPLE_DEVICES}
        savedGroups={[]}
        selectedDeviceIds={[]}
        intercomEndpoints={[]}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(offWorkspaceHtml).toContain('Nothing playing right now');
    expect(offWorkspaceHtml).not.toContain('clair de lune');

    const destHtml = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="destinations"
        nowPlayingSessions={[SAMPLE_SESSION]}
        devices={SAMPLE_DEVICES}
        savedGroups={[]}
        selectedDeviceIds={['dev-living']}
        firstTimeHausAudioPrompt
        intercomEndpoints={[]}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(destHtml).toContain('Haus Audio is now your system output');
    expect(destHtml).toContain('Living Room Hi-Fi');
    expect(destHtml).toContain('ON THIS NETWORK (NEARBY)');
    expect(destHtml).toContain('Hotel Suite TV');

    const rxHtml = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="receivers"
        nowPlayingSessions={[]}
        devices={SAMPLE_DEVICES}
        savedGroups={[]}
        selectedDeviceIds={[]}
        intercomEndpoints={[]}
        receiverConfig={{
          hubId: 'hub-narnia',
          enabled: true,
          friendlyName: 'Narnia Hub',
          hausIcon: 'speaker',
          airplayCategory: 'receiver',
          physicalOutputDeviceId: 'dac-0',
          defaultVolumePct: 45,
          maxVolumePct: 85,
          accessPolicy: 'home-members',
          enabledProtocols: ['haus-native', 'fcast', 'dlna', 'airplay2', 'cast'],
          arbitrationPolicy: 'prioritize-intercom',
          intercomInterruptionBehavior: 'duck',
          duckingAttenuationDb: -14,
          appleHomeEnabled: true,
        }}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
        onSaveReceiverConfig={() => undefined}
        onRenameHub={() => undefined}
      />,
    );
    expect(rxHtml).toContain('Narnia Hub');
    expect(rxHtml).toContain('Experimental');
  });

  it('renders 7.1.4 SurroundStageEditor and CameraTalkbackDestinationCard with external Hub routing', () => {
    const stageHtml = renderToStaticMarkup(
      <SurroundStageEditor
        activeRoles={['FL', 'FC', 'FR', 'LFE', 'SL', 'SR', 'BL', 'BR', 'TFL', 'TFR', 'TRL', 'TRR']}
        speakerDevices={SAMPLE_DEVICES}
        selectedRole="TFL"
        roleAssignments={{ TFL: 'dev-living' }}
        onSelectRole={() => undefined}
        onAssignSpeaker={() => undefined}
        onTestChannelTone={() => undefined}
      />,
    );
    expect(stageHtml).toContain('TFL');
    expect(stageHtml).toContain('TRR');
    expect(stageHtml).toContain('Play safe test tone');

    const talkHtml = renderToStaticMarkup(
      <CameraTalkbackDestinationCard
        destination={{
          cameraEntityId: 'camera.porch',
          mode: 'haus-hub',
          targetHubId: 'hub-narnia',
          cameraMicAuthorized: false,
          speakerVolumePct: 65,
        }}
        hubOptions={[{ value: 'hub-narnia', label: 'Narnia Hub' }]}
        speakerOptions={[{ value: 'dev-living', label: 'Living Room Hi-Fi' }]}
        onChange={() => undefined}
      />,
    );
    expect(talkHtml).toContain('Talkback &amp; Intercom Speaker');
    expect(talkHtml).toContain('Narnia Hub');
    expect(talkHtml).toContain('Allow camera microphone in Intercom');
  });

  it('renders MediaMeterLeaf only when real audio telemetry is active and never animates fake silence', () => {
    clearMediaMeterEvent('route-vu-1');
    const silentHtml = renderToStaticMarkup(<MediaMeterLeaf routeId="route-vu-1" />);
    expect(silentHtml).toBe('');

    ingestHubMediaMetersStateChanges({
      'route-vu-1': {
        routeId: 'route-vu-1',
        timestampMs: Date.now(),
        active: true,
        channels: [
          { peak: 0.75, rms: 0.52 },
          { peak: 0.68, rms: 0.48 },
        ],
        peakDbfs: -2.5,
        rmsDbfs: -5.8,
        driftPpm: 1.4,
      },
    });
    const activeHtml = renderToStaticMarkup(<MediaMeterLeaf routeId="route-vu-1" />);
    expect(activeHtml).toContain('LIVE SIGNAL');
    expect(activeHtml).toContain('-2.5 dBFS');
    expect(activeHtml).toContain('1.4 ppm');

    ingestHubMediaMetersStateChanges({
      'route-vu-1': {
        routeId: 'route-vu-1',
        timestampMs: Date.now(),
        active: false,
        channels: [],
        peakDbfs: -120,
        rmsDbfs: -120,
      },
    });
    expect(renderToStaticMarkup(<MediaMeterLeaf routeId="route-vu-1" />)).toBe('');
    clearMediaMeterEvent('route-vu-1');
  });

  it('renders MediaSyncStatusBar, BluetoothAudioPanel, and AcousticCalibrationWizard with QR vector graphic', () => {
    const syncHtml = renderToStaticMarkup(
      <MediaSyncStatusBar
        telemetry={{
          routeId: 'r-sync',
          playbackMode: 'synchronized-music',
          status: 'calibration-recommended',
          statusSummary: 'Run a quick calibration to align mixed speaker delays.',
          targetGroupLatencyMs: 240,
          maxObservedSkewMs: 1.2,
          clockLeaderId: 'hub-narnia',
          warnings: ['Bit-perfect unavailable for multi-speaker group.'],
          endpoints: [],
        }}
        onChangePlaybackMode={() => undefined}
        onOpenCalibration={() => undefined}
      />,
    );
    expect(syncHtml).toContain('Calibration recommended');
    expect(syncHtml).toContain('Synchronized Music');
    expect(syncHtml).toContain('Calibrate');

    const btHtml = renderToStaticMarkup(
      <BluetoothAudioPanel
        state={{
          hubId: 'hub-narnia',
          adapters: [],
          devices: [
            {
              id: 'bt:hub:112233445566',
              address: '11:22:33:44:55:66',
              name: 'Narnia Studio Headphones',
              hubId: 'hub-narnia',
              adapterId: 'hci0',
              paired: true,
              trusted: true,
              connected: true,
              blocked: false,
              activeProfile: 'a2dp',
              supportedRoles: ['a2dp-sink'],
              negotiatedCodec: 'aac',
              reportedDelayMs: 185,
              state: 'connected',
              lastSeenAt: 1000,
            },
          ],
          receiver: {
            enabled: true,
            hubId: 'hub-narnia',
            discoverable: false,
            acceptOnlyTrusted: true,
            activeTargetDeviceIds: [],
            feedbackGuardActive: false,
          },
        }}
        onToggleScan={() => undefined}
        onOpenReceiverPairingWindow={() => undefined}
      />,
    );
    expect(btHtml).toContain('Narnia Studio Headphones');
    expect(btHtml).toContain('A2DP · AAC');
    expect(btHtml).toContain('Pair Phone (60s)');

    const calHtml = renderToStaticMarkup(
      <AcousticCalibrationWizard
        selectedMode="mobile-browser"
        qr={{ size: 33, path: 'M4 4h1v1h-1z' }}
        session={{
          sessionId: 'cal_test123',
          listeningPositionId: 'default',
          captureMode: 'mobile-browser',
          stage: 'waiting-for-mic',
          chirpSpec: {
            kind: 'log-chirp',
            sampleRate: 48000,
            durationMs: 180,
            startHz: 250,
            endHz: 4500,
            amplitudeLinear: 0.125,
            trialsPerSpeaker: 3,
          },
          createdAtMs: 1000,
          expiresAtMs: 301000,
          updatedAtMs: 1000,
          micConnected: false,
          recordingActive: false,
          activeSpeakerIndex: 0,
          targets: [],
          deepLinkUrl: 'haus://calibrate?session=cal_test123',
          browserUrl: 'https://haus.local/api/media/calibration/web/cal_test123#token=abc',
          secureContextRequired: false,
          savedProfileIds: [],
        }}
        onSelectMode={() => undefined}
        onStartSession={() => undefined}
        onCancelSession={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(calHtml).toContain('Acoustic Latency Calibration');
    expect(calHtml).toContain('Scan with your phone camera');
    expect(calHtml).toContain('M4 4h1v1h-1z');
  });

  it('renders Master Output Controls, safe 25% default label when unknown (never fake 50%), mute, and stop actions', () => {
    const html = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="destinations"
        nowPlayingSessions={[]}
        devices={SAMPLE_DEVICES}
        savedGroups={[]}
        selectedDeviceIds={['dev-living']}
        deviceVolumesPct={{}}
        activeRouteMuted={false}
        intercomEndpoints={[]}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onDeviceVolume={() => undefined}
        onMasterVolume={() => undefined}
        onMasterMute={() => undefined}
        onEmergencyStop={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(html).toContain('Master Output Controls');
    expect(html).toContain('Master volume');
    expect(html).toContain('Safe 25%');
    expect(html).not.toContain('>50%<');
    expect(html).toContain('Mute');
    expect(html).toContain('Stop Audio');
  });

  it('renders AirPlay 2 on-screen 4-digit PIN entry banner and Pair with PIN recovery action', () => {
    const html = renderToStaticMarkup(
      <UniversalMediaWorkspace
        initialTab="destinations"
        nowPlayingSessions={[]}
        devices={SAMPLE_DEVICES}
        savedGroups={[]}
        selectedDeviceIds={[]}
        deviceVolumesPct={{}}
        activeRouteMuted={false}
        intercomEndpoints={[]}
        interruptedReason="airplay_pairing_required:192.168.4.224:7000"
        airplayPairing={{
          prompt: {
            sessionId: 'sess-1',
            deviceId: 'dev-tv',
            deviceName: 'Living Room Apple TV',
            host: '192.168.4.224',
            port: 7000,
            stage: 'awaiting-pin',
          },
          onSubmitPin: () => undefined,
          onRetry: () => undefined,
          onCancel: () => undefined,
          onStartFromError: () => undefined,
        }}
        onToggleDevice={() => undefined}
        onSelectGroup={() => undefined}
        onDeviceVolume={() => undefined}
        onMasterVolume={() => undefined}
        onMasterMute={() => undefined}
        onEmergencyStop={() => undefined}
        onSaveGroup={() => undefined}
        onStartIntercom={() => undefined}
      />,
    );
    expect(html).toContain('Enter AirPlay code for Living Room Apple TV');
    expect(html).toContain('airplay-pin-input');
    expect(html).toContain('Pair &amp; Connect');
    expect(html).toContain('Pair with PIN');
  });
});
