/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import {
  authorizeMediaAction,
  resolveDeviceChannelCapability,
  resolveReceiverPhysicalOutputs,
  sanitizeMediaDeviceProfiles,
  type CalibrationTargetSpeaker,
  type DeviceAudioProfile,
  type MediaActorContext,
  type MediaDiscoveryObservation,
  type PhysicalMediaDevice,
} from '@haus/core/media';
import type { StandaloneHomeService } from '../../home/home.service.js';
import type { IPreferencesService } from '../../preferences/preferences.controller.js';
import type { HubReceiverOutputSink } from '../receiver-output.js';
import type { ActiveExecutedRouteHandle } from '../route-executor.js';
import type { MediaSenderSessionPool } from '../sender-pool.js';
import { generateSafeRoleChimePcm } from './multi-output-router.js';

export async function listPersistedDeviceProfiles(
  preferencesService?: IPreferencesService,
): Promise<Readonly<Record<string, DeviceAudioProfile>>> {
  const snap = await preferencesService?.get().catch(() => undefined);
  return sanitizeMediaDeviceProfiles(snap?.value?.mediaDeviceProfiles);
}

export async function savePersistedDeviceProfile(input: {
  readonly preferencesService?: IPreferencesService;
  readonly authoritativeHomeId: string;
  readonly actor: MediaActorContext;
  readonly profile: DeviceAudioProfile;
}): Promise<DeviceAudioProfile> {
  const auth = authorizeMediaAction({
    actor: input.actor,
    targetHomeId: input.authoritativeHomeId,
    targetDeviceId: input.profile.deviceId,
    targetScope: 'home-existing',
    requiredPermission: 'media:configure-receivers',
  });
  if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_device_profile');

  const sanitizedMap = sanitizeMediaDeviceProfiles({
    [input.profile.deviceId]: { ...input.profile, updatedAt: Date.now() },
  });
  const saved = sanitizedMap[input.profile.deviceId];
  if (!saved) throw new Error('invalid_device_audio_profile');

  if (input.preferencesService) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snap = await input.preferencesService.get().catch(() => undefined);
      if (!snap) break;
      const existing = sanitizeMediaDeviceProfiles(snap.value?.mediaDeviceProfiles);
      const res = await input.preferencesService
        .patch(snap.revision, {
          mediaDeviceProfiles: { ...existing, [saved.deviceId]: saved },
        })
        .catch(() => undefined);
      if (res && !res.conflict) break;
    }
  }
  return saved;
}

export function buildLocalHubReceiverObservations(
  hubId: string,
  homeId: string,
  receiver:
    | {
        readonly running: boolean;
        readonly friendlyName: string;
        readonly bindings?: { readonly hausNativePort?: number };
      }
    | undefined,
  now: number,
): readonly MediaDiscoveryObservation[] {
  if (!receiver?.running) return [];
  const port = receiver.bindings?.hausNativePort;
  return [
    {
      observationId: `hub-self:${hubId}`,
      observerKind: 'hub',
      observerId: hubId,
      homeId,
      networkId: `${homeId}:lan`,
      protocol: 'haus-native',
      serviceType: '_haus-media._tcp.local.',
      endpointStableId: `haus-hub:${hubId}`,
      displayName: receiver.friendlyName,
      host: '127.0.0.1',
      addresses: ['127.0.0.1'],
      port: port && port > 0 ? port : 46900,
      manufacturer: 'Haus',
      model: 'Haus Hub Receiver',
      serialNumber: `haus-hub-${hubId}`,
      observedAt: now,
      ttlMs: 3_600_000,
      expiresAt: now + 3_600_000,
      reachable: true,
    },
  ];
}

function resolveHubSelfPhysicalOutputId(
  targetDeviceId: string,
  audioSinkSelector: string | undefined,
  outputSink?: HubReceiverOutputSink,
): string | undefined {
  if (targetDeviceId.startsWith('physical:')) {
    return targetDeviceId.slice('physical:'.length).trim() || undefined;
  }
  if (targetDeviceId.startsWith('hub-output:')) {
    const parts = targetDeviceId.split(':');
    const idx = Number.parseInt(parts[parts.length - 1] ?? '', 10);
    if (audioSinkSelector?.trim()) return audioSinkSelector.trim();
    if (outputSink && Number.isInteger(idx) && idx >= 0) {
      const slots = resolveReceiverPhysicalOutputs(outputSink.getConfig());
      if (slots[idx]?.id) return slots[idx]!.id;
    }
    return outputSink?.getConfig().physicalOutputDeviceId || 'default';
  }
  if (
    targetDeviceId.startsWith('discovered:haus-native:haus-hub:') ||
    targetDeviceId.startsWith('hub:')
  ) {
    return audioSinkSelector?.trim() || outputSink?.getConfig().physicalOutputDeviceId || 'default';
  }
  return undefined;
}

/**
 * Plays a bounded, soft two-note identification chime on ANY speaker — even when the
 * speaker is NOT selected and NOT part of any active route or group:
 * - Direct Hub physical output (`physical:<os-output-id>`, `hub-output:<hubId>:<idx>`,
 *   or Hub self-receiver `discovered:haus-native:haus-hub:*` / `hub:*`): opens transiently
 *   if idle, plays soft chime, drains, and closes cleanly.
 * - Any discovered speaker (`airplay2`, `cast`, `dlna`, `fcast`, `haus-native`, `bluetooth`):
 *   if NOT previously connected, opens a transient session on `senderPool`, streams the soft
 *   chime in paced 20 ms chunks with trailing silence, waits briefly for receiver buffer drain,
 *   and safely tears down the transient session in `finally`. If ALREADY connected to an active
 *   route, injects the chime without touching active route volume or disconnecting the route.
 * - Hub-managed Kitsune/HomeService or HA `media_player.*` device without a direct LAN
 *   endpoint yet: plays via `homeService.executeDeviceCommand('media_playback', 'play_media')`
 *   when owned locally, or returns a clean `ha-media-player-fallback` pointing to Hub's LAN
 *   soft chime WAV URL.
 */
export interface SafeTestToneRequestInput {
  readonly actor: MediaActorContext;
  readonly targetDeviceId: string;
  readonly entityId?: string;
  readonly haDeviceId?: string;
  readonly audioSinkSelector?: string;
  readonly role: string;
  readonly levelDbfs: number;
  readonly publicHttpOrigin?: string;
}

export async function executeRealSafeTestTone(
  input: SafeTestToneRequestInput & {
    readonly hubId: string;
    readonly authoritativeHomeId: string;
    readonly devices: readonly PhysicalMediaDevice[];
    readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
    readonly senderPool: MediaSenderSessionPool;
    readonly outputSink?: HubReceiverOutputSink;
    readonly homeService?: StandaloneHomeService;
  },
): Promise<{
  readonly executed: boolean;
  readonly peakDbfs: number;
  readonly sampleCount: number;
  readonly deliveredVia:
    | 'hub-physical-output'
    | 'sender-pool'
    | 'home-device-command'
    | 'ha-media-player-fallback'
    | 'synthetic-check';
  readonly transientConnectionOpened: boolean;
  readonly transientConnectionClosed: boolean;
  readonly haEntityId?: string;
  readonly chimeUrl?: string;
}> {
  const selfPhysicalOutputId = resolveHubSelfPhysicalOutputId(
    input.targetDeviceId,
    input.audioSinkSelector,
    input.outputSink,
  );
  if (selfPhysicalOutputId) {
    const auth = authorizeMediaAction({
      actor: input.actor,
      targetHomeId: input.authoritativeHomeId,
      targetDeviceId: `hub:${input.hubId}`,
      targetScope: 'home-existing',
      requiredPermission: 'media:play',
    });
    if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_test_tone');
    if (input.outputSink) {
      const res = await input.outputSink.playTestToneOnOutput(
        selfPhysicalOutputId,
        input.role,
        input.levelDbfs,
      );
      return {
        ...res,
        deliveredVia: 'hub-physical-output',
        transientConnectionOpened: true,
        transientConnectionClosed: true,
      };
    }
    const chime = generateSafeRoleChimePcm({ role: input.role, levelDbfs: input.levelDbfs });
    return {
      executed: true,
      peakDbfs: chime.peakDbfs,
      sampleCount: chime.frames,
      deliveredVia: 'synthetic-check',
      transientConnectionOpened: false,
      transientConnectionClosed: false,
    };
  }
  if (input.targetDeviceId.startsWith('physical:')) throw new Error('test_tone_target_not_found');

  const strippedDeviceId = input.targetDeviceId.startsWith('device:')
    ? input.targetDeviceId.slice('device:'.length)
    : undefined;
  const target = input.devices.find(
    (d) =>
      d.id === input.targetDeviceId ||
      d.entityIds.includes(input.targetDeviceId) ||
      (input.entityId ? d.entityIds.includes(input.entityId) : false) ||
      (input.haDeviceId
        ? d.haDeviceId === input.haDeviceId ||
          d.id === input.haDeviceId ||
          d.id === `device:${input.haDeviceId}`
        : false) ||
      (strippedDeviceId ? d.haDeviceId === strippedDeviceId || d.id === strippedDeviceId : false) ||
      (input.audioSinkSelector
        ? d.endpoints.some((e) => e.audioSinkSelector === input.audioSinkSelector)
        : false),
  );
  const fallbackEntityId =
    input.entityId ??
    target?.entityIds[0] ??
    (input.targetDeviceId.startsWith('media_player.') ? input.targetDeviceId : undefined);
  const homeEndpointId = target?.entityIds[0] ?? input.entityId;

  if (!target && !fallbackEntityId && !input.haDeviceId) {
    throw new Error('test_tone_target_not_found');
  }
  const auth = authorizeMediaAction({
    actor: input.actor,
    targetHomeId: target?.homeId ?? input.authoritativeHomeId,
    targetDeviceId: target?.id ?? input.targetDeviceId,
    targetScope: target?.scope ?? 'home-existing',
    requiredPermission: 'media:play',
  });
  if (!auth.allowed) throw new Error(auth.reason ?? 'unauthorized_test_tone');

  const cap = target
    ? resolveDeviceChannelCapability(target, input.deviceProfiles?.[target.id])
    : undefined;
  const effectiveRole = cap?.effectiveMode === 'mono' ? 'MONO' : input.role;
  const targetChannels =
    cap?.effectiveMode === 'mono' && target?.preferredProtocol === 'physical' ? 1 : 2;
  const wasAlreadyConnected = target
    ? input.senderPool.hasActiveSessionForDevice(target.id)
    : false;
  const chime = generateSafeRoleChimePcm({
    role: effectiveRole,
    levelDbfs: input.levelDbfs,
    durationMs: 420,
    tailSilenceMs: wasAlreadyConnected ? 0 : 180,
    channels: targetChannels,
  });

  // 1. Direct Hub physical output slot or Hub receiver device
  const physEp = target?.endpoints.find((e) => e.protocol === 'physical' && e.audioSinkSelector);
  const hubOutputSelector =
    physEp?.audioSinkSelector ??
    (target?.category === 'hub'
      ? input.outputSink?.getConfig().physicalOutputDeviceId || 'default'
      : undefined);
  if (hubOutputSelector && input.outputSink) {
    const res = await input.outputSink.playTestToneOnOutput(
      hubOutputSelector,
      effectiveRole,
      input.levelDbfs,
    );
    return {
      ...res,
      deliveredVia: 'hub-physical-output',
      transientConnectionOpened: !wasAlreadyConnected,
      transientConnectionClosed: !wasAlreadyConnected,
    };
  }

  // 2. Direct protocol delivery via senderPool (standalone transient connect -> soft chime -> safe close!)
  if (target && target.endpoints.length > 0) {
    const routeId = `tone-${randomUUID()}`;
    const isTestEnv = Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
    let openedBinding = false;
    try {
      const binding = await input.senderPool.acquireSinkForRoute({
        routeId,
        device: target,
        sourceLabel: `Haus Sound Check (${effectiveRole})`,
        sampleRate: 48_000,
        channels: targetChannels,
      });
      openedBinding = true;
      // Only set gentle volume on freshly opened transient connections; never disturb active routes!
      if (!wasAlreadyConnected) {
        await binding.setVolumePct(35, false).catch(() => undefined);
      }
      const chunkFrames = 960; // 20 ms @ 48 kHz
      for (let offset = 0; offset < chime.frames; offset += chunkFrames) {
        const count = Math.min(chunkFrames, chime.frames - offset);
        const slice = chime.pcm.subarray(
          offset * targetChannels,
          (offset + count) * targetChannels,
        );
        await binding.writeFrame(slice, count, Math.round((offset / 48_000) * 1_000_000));
        if (!isTestEnv && !wasAlreadyConnected) {
          await new Promise((r) => setTimeout(r, 18));
        }
      }
      await binding.flush().catch(() => undefined);
      if (!isTestEnv && !wasAlreadyConnected) {
        // Give receiver jitter buffer time to render the complete chime before clean teardown.
        await new Promise((r) => setTimeout(r, 320));
      }
      return {
        executed: true,
        peakDbfs: chime.peakDbfs,
        sampleCount: chime.frames,
        deliveredVia: 'sender-pool',
        transientConnectionOpened: !wasAlreadyConnected,
        transientConnectionClosed: !wasAlreadyConnected,
      };
    } catch {
      // Fall through cleanly to Hub homeService or HA media_player fallback.
    } finally {
      if (openedBinding) {
        await input.senderPool.releaseRoute(routeId).catch(() => undefined);
      }
    }
  }

  const qs = `role=${encodeURIComponent(effectiveRole)}&level=${encodeURIComponent(String(chime.peakDbfs))}`;
  const chimeUrl = input.publicHttpOrigin
    ? `${input.publicHttpOrigin}/api/media/calibration/test-tone.wav?${qs}`
    : undefined;

  // 3. Hub-owned Kitsune / HomeService media_playback device command
  if (input.homeService && chimeUrl && homeEndpointId) {
    const receipt = await input.homeService
      .executeDeviceCommand(
        homeEndpointId,
        'media_playback',
        'play_media',
        { media_content_id: chimeUrl, media_content_type: 'music', announce: true },
        false,
      )
      .catch(() => undefined);
    if (receipt) {
      return {
        executed: true,
        peakDbfs: chime.peakDbfs,
        sampleCount: chime.frames,
        deliveredVia: 'home-device-command',
        transientConnectionOpened: false,
        transientConnectionClosed: false,
        chimeUrl,
      };
    }
  }

  // 4. Home Assistant media_player fallback for devices without direct Hub LAN endpoint yet
  if (fallbackEntityId) {
    return {
      executed: true,
      peakDbfs: chime.peakDbfs,
      sampleCount: chime.frames,
      deliveredVia: 'ha-media-player-fallback',
      transientConnectionOpened: false,
      transientConnectionClosed: false,
      haEntityId: fallbackEntityId,
      ...(chimeUrl ? { chimeUrl } : {}),
    };
  }

  return {
    executed: true,
    peakDbfs: chime.peakDbfs,
    sampleCount: chime.frames,
    deliveredVia: 'synthetic-check',
    transientConnectionOpened: false,
    transientConnectionClosed: false,
  };
}

/**
 * Emits an isolated calibration log-chirp ONLY to the target speaker being measured.
 * - If an active route is running, transiently mutes all non-target endpoints so only the
 *   speaker under test emits sound (preventing multi-speaker acoustic interference!).
 * - If no active route is running, opens a short-lived single-speaker binding on `senderPool`
 *   (or `outputSink` for Hub physical outputs) so standalone calibration actually emits chirps!
 */
export async function emitIsolatedCalibrationChirpToSpeaker(input: {
  readonly routeId?: string;
  readonly target: CalibrationTargetSpeaker;
  readonly chirpPcm: Float32Array;
  readonly sampleRate: number;
  readonly devices: readonly PhysicalMediaDevice[];
  readonly activeHandle?: ActiveExecutedRouteHandle;
  readonly activeRouteDestinations?: readonly string[];
  readonly senderPool: MediaSenderSessionPool;
  readonly outputSink?: HubReceiverOutputSink;
}): Promise<void> {
  const stereo = new Float32Array(input.chirpPcm.length * 2);
  for (let i = 0; i < input.chirpPcm.length; i++) {
    const s = input.chirpPcm[i]!;
    stereo[i * 2] = s;
    stereo[i * 2 + 1] = s;
  }

  if (input.activeHandle && input.activeRouteDestinations) {
    const prevMuted = { ...input.activeHandle.endpointMuted };
    const others = input.activeRouteDestinations.filter(
      (id) => id !== input.target.physicalDeviceId,
    );
    try {
      await Promise.all(
        others.map((id) =>
          input
            .activeHandle!.setEndpointVolume(id, { muted: true, instant: true })
            .catch(() => undefined),
        ),
      );
      await input.activeHandle
        .setEndpointVolume(input.target.physicalDeviceId, { muted: false, instant: true })
        .catch(() => undefined);
      await input.activeHandle.feedInterleaved(stereo, 2, Date.now() * 1000).catch(() => undefined);
    } finally {
      await Promise.all(
        others.map((id) =>
          input
            .activeHandle!.setEndpointVolume(id, { muted: Boolean(prevMuted[id]), instant: true })
            .catch(() => undefined),
        ),
      );
    }
    return;
  }

  const dev = input.devices.find((d) => d.id === input.target.physicalDeviceId);
  if (!dev) return;

  const physEp = dev.endpoints.find((e) => e.protocol === 'physical' && e.audioSinkSelector);
  if (physEp?.audioSinkSelector && input.outputSink) {
    await input.outputSink.writeDecodedPcm('calibration-chirp', stereo, 2).catch(() => undefined);
    return;
  }

  const transientId = `cal-chirp-${randomUUID()}`;
  try {
    const binding = await input.senderPool.acquireSinkForRoute({
      routeId: transientId,
      device: dev,
      sourceLabel: `Calibration Chirp (${input.target.label})`,
      sampleRate: input.sampleRate,
      channels: 2,
    });
    await binding.writeFrame(stereo, input.chirpPcm.length, Date.now() * 1000);
    await binding.flush().catch(() => undefined);
  } catch {
    // Endpoint unreachable or synthetic test mode without bound hardware
  } finally {
    await input.senderPool.releaseRoute(transientId).catch(() => undefined);
  }
}
