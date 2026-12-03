/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  arbitrateReceiverSession,
  authorizeMediaAction,
  ClockDomainEstimator,
  compileGroupToMediaGraph,
  computeBinauralCues,
  computeGroupMemberVolumes,
  computeSpatialObjectSpeakerGains,
  encodeFirstOrderAmbisonics,
  evaluateBitPerfectPath,
  interpolatePlaybackPosition,
  PushToTalkWatchdog,
  reconcileMediaInventory,
  reconcileNowPlayingSessions,
  ReplayProtectionWindow,
  resolveCameraTalkbackRouting,
  resolveInterruptionRestoration,
  rotateObjectForHeadTracking,
  sanitizeCameraTalkbackTargets,
  sanitizeSavedMediaGroups,
  STANDARD_SPEAKER_GEOMETRY,
  validateMediaGraph,
  type MediaAudioFormat,
} from '../../src/media/index.js';

const STEREO_96K: MediaAudioFormat = {
  codec: 'pcm-s24le',
  sampleFormat: 's24le',
  sampleRate: 96_000,
  channels: 2,
  layout: '2.0',
};

describe('@haus/core/media — Graph, Spatial, Sync, Arbitration, Intercom & Security', () => {
  it('detects cycles and source===sink feedback loops in MediaGraph and verifies bit-perfect conditions', () => {
    const cyclic = validateMediaGraph({
      id: 'g-cycle',
      sessionId: 's-1',
      revision: 1,
      nodes: [
        {
          id: 'src',
          kind: 'source',
          label: 'Source',
          executionNodeId: 'hub-1',
          format: STEREO_96K,
        },
        { id: 'dsp1', kind: 'dsp', label: 'EQ', executionNodeId: 'hub-1', format: STEREO_96K },
        { id: 'dsp2', kind: 'dsp', label: 'Delay', executionNodeId: 'hub-1', format: STEREO_96K },
      ],
      edges: [
        { id: 'e1', fromNodeId: 'src', toNodeId: 'dsp1', transport: 'in-process' },
        { id: 'e2', fromNodeId: 'dsp1', toNodeId: 'dsp2', transport: 'in-process' },
        { id: 'e3', fromNodeId: 'dsp2', toNodeId: 'dsp1', transport: 'in-process' },
      ],
    });
    expect(cyclic.valid).toBe(false);
    expect(cyclic.errors).toContain('cycle_detected_in_media_graph');

    const feedback = validateMediaGraph({
      id: 'g-loop',
      sessionId: 's-2',
      revision: 1,
      nodes: [
        {
          id: 'src',
          kind: 'source',
          label: 'Cap',
          executionNodeId: 'client-1',
          physicalDeviceId: 'virtual:haus-audio',
          endpointId: 'ep-loop',
          format: STEREO_96K,
        },
        {
          id: 'snk',
          kind: 'sink',
          label: 'Out',
          executionNodeId: 'client-1',
          physicalDeviceId: 'virtual:haus-audio',
          endpointId: 'ep-loop',
          format: STEREO_96K,
        },
      ],
      edges: [{ id: 'e-loop', fromNodeId: 'src', toNodeId: 'snk', transport: 'in-process' }],
    });
    expect(feedback.valid).toBe(false);
    expect(feedback.errors.some((e) => e.includes('loopback_feedback_hazard'))).toBe(true);

    const bitPerfectOk = evaluateBitPerfectPath([
      { id: 'src', kind: 'source', label: 'FLAC', executionNodeId: 'hub-1', format: STEREO_96K },
      { id: 'snk', kind: 'sink', label: 'USB DAC', executionNodeId: 'hub-1', format: STEREO_96K },
    ]);
    expect(bitPerfectOk.bitPerfect).toBe(true);

    const brokenByEq = evaluateBitPerfectPath([
      { id: 'src', kind: 'source', label: 'FLAC', executionNodeId: 'hub-1', format: STEREO_96K },
      {
        id: 'dsp',
        kind: 'dsp',
        label: 'EQ',
        executionNodeId: 'hub-1',
        format: STEREO_96K,
        dsp: {
          bitPerfectBypass: false,
          gainDb: 0,
          balance: 0,
          phaseInvert: false,
          delayMs: 0,
          eqBands: [
            { id: 'b1', enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: 3, q: 1 },
          ],
        },
      },
      { id: 'snk', kind: 'sink', label: 'USB DAC', executionNodeId: 'hub-1', format: STEREO_96K },
    ]);
    expect(brokenByEq.bitPerfect).toBe(false);
    expect(brokenByEq.reasons).toContain('parametric_eq_active');
  });

  it('compiles 7.1.4 reference spatial surround groups into acyclic channel-routing graphs', () => {
    const roles = [
      'FL',
      'FR',
      'FC',
      'LFE',
      'SL',
      'SR',
      'BL',
      'BR',
      'TFL',
      'TFR',
      'TRL',
      'TRR',
    ] as const;
    const devices = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: roles.map((r, idx) => ({
        entityId: `media_player.spk_${idx}`,
        deviceId: `dev-${idx}`,
        name: `Speaker ${r}`,
        available: true,
      })),
      observations: [],
      now: 1_000,
    });

    const group = {
      id: 'grp-714',
      name: 'Cinema 7.1.4',
      mode: 'surround' as const,
      layout: '7.1.4' as const,
      masterVolumePct: 70,
      balance: 0,
      exposeVirtualOsDevice: true,
      virtualDeviceName: 'Cinema 7.1.4 Haus',
      members: devices.map((dev, idx) => ({
        physicalDeviceId: dev.id,
        assignedRoles: [roles[idx]!],
        volumeTrimDb: 0,
        delayOffsetMs: idx * 2,
        muted: false,
        ...(roles[idx] === 'LFE' ? { crossoverHz: 80 } : {}),
      })),
      updatedAt: 1_000,
    };

    const compiled = compileGroupToMediaGraph({
      sessionId: 'sess-714',
      sourceNodeId: 'src-appletv',
      sourceLabel: 'Media Source',
      sourceExecutionNodeId: 'hub-1',
      sourceFormat: {
        codec: 'pcm-f32le',
        sampleFormat: 'f32le',
        sampleRate: 48_000,
        channels: 12,
        layout: '7.1.4',
      },
      group,
      devicesById: new Map(devices.map((d) => [d.id, d])),
    });
    const validation = validateMediaGraph(compiled.graph);
    expect(validation.valid).toBe(true);

    const volumes = computeGroupMemberVolumes(group);
    expect(volumes).toHaveLength(12);
  });

  it('computes energy-normalized 3D VBAP speaker gains, head rotation, Ambisonics, and binaural cues', () => {
    const speakers = (['FL', 'FR', 'SL', 'SR', 'TFL', 'TFR'] as const).map(
      (role) => STANDARD_SPEAKER_GEOMETRY[role],
    );
    const gains = computeSpatialObjectSpeakerGains(
      {
        id: 'heli-1',
        azimuthDeg: -30,
        elevationDeg: 15,
        distanceM: 2.0,
        spread: 0.1,
        gainLinear: 1,
      },
      speakers,
    );
    const power = [...gains.values()].reduce((acc, g) => acc + g * g, 0);
    expect(power).toBeGreaterThan(0.85);
    expect(power).toBeLessThanOrEqual(1.05);
    expect((gains.get('FL') ?? 0) + (gains.get('TFL') ?? 0)).toBeGreaterThan(gains.get('SR') ?? 0);

    const rotated = rotateObjectForHeadTracking(
      {
        azimuthDeg: 0,
        elevationDeg: 0,
      },
      { yawDeg: 30, pitchDeg: 0, rollDeg: 0 },
    );
    expect(rotated.azimuthDeg).toBeCloseTo(-30, 3);

    const [w, y, z, x] = encodeFirstOrderAmbisonics(0, 0);
    expect(w).toBeCloseTo(1, 4);
    expect(x).toBeCloseTo(1, 4);
    expect(y).toBeCloseTo(0, 4);
    expect(z).toBeCloseTo(0, 4);

    const cuesRight = computeBinauralCues(60, 0, 48_000);
    expect(cuesRight.rightGain).toBeGreaterThan(cuesRight.leftGain);
    expect(cuesRight.leftDelaySamples).toBeGreaterThan(0);
    expect(cuesRight.rightDelaySamples).toBe(0);
  });

  it('estimates clock offset and drift in ppm and deduplicates Now Playing sessions cleanly', () => {
    const estimator = new ClockDomainEstimator();
    let est = estimator.ingest({
      t1ClientSendUs: 0,
      t2ServerRecvUs: 5_000,
      t3ServerSendUs: 5_100,
      t4ClientRecvUs: 1_100,
    });
    for (let sec = 1; sec <= 8; sec++) {
      const localUs = sec * 1_000_000;
      const driftUs = sec * 25; // +25 ppm
      est = estimator.ingest({
        t1ClientSendUs: localUs,
        t2ServerRecvUs: localUs + 5_000 + driftUs,
        t3ServerSendUs: localUs + 5_100 + driftUs,
        t4ClientRecvUs: localUs + 1_100,
      });
    }
    expect(est.confidence).toBeGreaterThan(0.5);
    expect(est.driftPpm).toBeGreaterThan(18);
    expect(est.driftPpm).toBeLessThan(32);

    const pos = interpolatePlaybackPosition(
      {
        state: 'playing',
        positionSec: 40,
        positionUpdatedAtMs: 10_000,
        durationSec: 180,
      },
      15_500,
    );
    expect(pos).toBeCloseTo(45.5, 3);

    const deduped = reconcileNowPlayingSessions(
      [
        {
          sessionId: 'haus:route-1',
          authoritativeSource: 'haus-session',
          state: 'playing',
          mediaType: 'music',
          title: 'Everything In Its Right Place',
          muted: false,
          destinationDeviceIds: ['dev-living'],
          destinationNames: ['Living Room Hi-Fi'],
          primaryEntityId: 'media_player.living_hifi',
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
          routeHealth: 'healthy',
        },
      ],
      [
        {
          sessionId: 'ha:media_player.living_hifi',
          authoritativeSource: 'ha-entity',
          state: 'playing',
          mediaType: 'music',
          title: 'Everything In Its Right Place',
          artworkUrl: '/api/media_player_proxy/art.jpg',
          volumePct: 62,
          muted: false,
          destinationDeviceIds: ['dev-living'],
          destinationNames: ['Living Room Hi-Fi'],
          primaryEntityId: 'media_player.living_hifi',
          supportedControls: {
            playPause: true,
            stop: false,
            next: false,
            previous: false,
            seek: false,
            volume: true,
            mute: true,
            selectSource: false,
            group: false,
          },
          routeHealth: 'healthy',
        },
      ],
    );
    expect(deduped).toHaveLength(1);
    expect(deduped[0]!.authoritativeSource).toBe('haus-session');
    expect(deduped[0]!.artworkUrl).toBe('/api/media_player_proxy/art.jpg');
    expect(deduped[0]!.volumePct).toBe(62);
  });

  it('ducks and safely restores interrupted sessions unless the user changed playback in the meantime', () => {
    const decision = arbitrateReceiverSession({
      config: {
        arbitrationPolicy: 'prioritize-intercom',
        intercomInterruptionBehavior: 'duck',
        duckingAttenuationDb: -12,
      },
      current: {
        sessionId: 'music-1',
        priority: 'music',
        protocol: 'airplay2',
        state: 'playing',
        volumePct: 80,
        stateRevision: 4,
      },
      incomingPriority: 'intercom',
    });

    expect(decision.action).toBe('accept-duck');
    if (decision.action !== 'accept-duck') throw new Error('expected duck');
    expect(decision.attenuatedVolumePct).toBeLessThan(30);

    const restored = resolveInterruptionRestoration(decision.restoreTicket, {
      sessionId: 'music-1',
      priority: 'music',
      protocol: 'airplay2',
      state: 'playing',
      volumePct: decision.attenuatedVolumePct,
      stateRevision: 4,
    });
    expect(restored.shouldRestoreVolume).toBe(true);
    expect(restored.targetVolumePct).toBe(80);

    // User manually changed state during interruption -> do NOT overwrite!
    const userModified = resolveInterruptionRestoration(decision.restoreTicket, {
      sessionId: 'music-1',
      priority: 'music',
      protocol: 'airplay2',
      state: 'paused',
      volumePct: 15,
      stateRevision: 5,
    });
    expect(userModified.shouldRestoreVolume).toBe(false);
    expect(userModified.shouldResumePlayback).toBe(false);
  });

  it('enforces PTT focus-loss/timeout auto-release, talkback mic separation, anti-replay, and sanitizers', () => {
    const watchdog = new PushToTalkWatchdog({ heartbeatTimeoutMs: 2000, maxTransmitMs: 60_000 });
    watchdog.engage(1_000);
    expect(watchdog.check(1_500).transmitting).toBe(true);
    expect(watchdog.onFocusLost()).toBe(true);
    expect(watchdog.check(1_501).transmitting).toBe(false);

    watchdog.engage(2_000);
    const expired = watchdog.check(4_500);
    expect(expired.transmitting).toBe(false);
    expect(expired.autoReleasedReason).toBe('ptt_heartbeat_timeout');

    const talkback = resolveCameraTalkbackRouting(
      {
        cameraEntityId: 'camera.nursery',
        mode: 'haus-hub',
        targetHubId: 'hub-hallway',
        cameraMicAuthorized: false,
        speakerVolumePct: 55,
      },
      false,
    );
    expect(talkback.valid).toBe(true);
    expect(talkback.useCameraNativeSpeaker).toBe(false);
    expect(talkback.externalHubIds).toEqual(['hub-hallway']);
    expect(talkback.cameraMicrophoneAllowed).toBe(false);

    const replay = new ReplayProtectionWindow();
    expect(replay.accept(10)).toBe(true);
    expect(replay.accept(10)).toBe(false);
    expect(replay.accept(12)).toBe(true);
    expect(replay.accept(11)).toBe(true);
    expect(replay.accept(11)).toBe(false);

    const guestDenied = authorizeMediaAction({
      actor: {
        userId: 'guest-1',
        homeId: 'home-1',
        role: 'guest',
        grantedScopes: [],
      },
      targetHomeId: 'home-1',
      targetDeviceId: 'hub-1',
      targetScope: 'home-existing',
      requiredPermission: 'intercom:two-way',
      requiresMicrophone: true,
    });
    expect(guestDenied.allowed).toBe(false);

    const groups = sanitizeSavedMediaGroups({
      g1: {
        id: 'g1',
        name: 'Studio',
        mode: 'stereo-pair',
        layout: '2.0',
        masterVolumePct: 120,
        members: [{ physicalDeviceId: 'd1', assignedRoles: ['FL'] }],
      },
    });
    expect(groups.g1?.masterVolumePct).toBe(100);

    const targets = sanitizeCameraTalkbackTargets({
      'camera.front': {
        cameraEntityId: 'camera.front',
        mode: 'haus-hub',
        targetHubId: 'hub-entry',
        cameraMicAuthorized: false,
        speakerVolumePct: 70,
      },
    });
    expect(targets['camera.front']?.targetHubId).toBe('hub-entry');
  });
});
