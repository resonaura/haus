/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  AirPlayReceiverCategory,
  HubMediaReceiverConfig,
  HubPhysicalOutputSlot,
  InterruptionBehavior,
  ReceiverAccessPolicy,
  SessionArbitrationPolicy,
} from './arbitration.js';
import {
  buildCalibrationRouteFingerprint,
  type EndpointCalibrationRecord,
  type PlaybackProfileId,
} from './clock.js';
import type { MediaGroupMember, MediaGroupMode, SavedMediaGroup } from './groups.js';
import type { CameraTalkbackDestinationConfig, CameraTalkbackDestinationMode } from './intercom.js';
import type {
  ChannelLayoutId,
  DeviceChannelMode,
  MediaCodecId,
  MediaProtocolId,
  SpeakerRole,
} from './types.js';

export interface SavedSystemAudioRoute {
  readonly id: string;
  readonly virtualDeviceName: string;
  readonly destinationDeviceIds: readonly string[];
  readonly groupId?: string;
  readonly profile: PlaybackProfileId;
  readonly autoReconnectLocal: boolean;
  readonly allowAuthorizedRemote: boolean;
  readonly updatedAt: number;
}

const VALID_PROTOCOLS = new Set<MediaProtocolId>([
  'haus-native',
  'airplay1',
  'airplay2',
  'cast',
  'fcast',
  'dlna',
  'physical',
  'bluetooth',
  'sonos',
  'camera-talkback',
]);

const VALID_MODES = new Set<MediaGroupMode>([
  'duplicate',
  'stereo-pair',
  'surround',
  'custom-matrix',
]);

const VALID_LAYOUTS = new Set<ChannelLayoutId>([
  'mono',
  '2.0',
  '2.1',
  '3.1',
  '4.0',
  '5.1',
  '7.1',
  '5.1.2',
  '5.1.4',
  '7.1.2',
  '7.1.4',
  'custom',
]);

const VALID_ROLES = new Set<SpeakerRole>([
  'MONO',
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
]);

const VALID_PROFILES = new Set<PlaybackProfileId>([
  'music',
  'whole-home',
  'cinema',
  'surround',
  'interactive',
  'gaming',
  'intercom',
  'monitoring',
]);

const VALID_AIRPLAY_CATEGORIES = new Set<AirPlayReceiverCategory>([
  'speaker',
  'receiver',
  'tv',
  'soundbar',
  'generic',
]);

const VALID_ACCESS_POLICIES = new Set<ReceiverAccessPolicy>([
  'disabled',
  'home-members',
  'paired-devices',
  'pin-protected',
  'same-network-authenticated',
]);

const VALID_ARBITRATION = new Set<SessionArbitrationPolicy>([
  'replace',
  'reject-when-busy',
  'ask',
  'mix',
  'prioritize-announcements',
  'prioritize-intercom',
]);

const VALID_INTERRUPTION = new Set<InterruptionBehavior>(['duck', 'pause', 'replace', 'mix']);

const VALID_TALKBACK_MODES = new Set<CameraTalkbackDestinationMode>([
  'camera-native',
  'haus-hub',
  'media-endpoint',
  'combined-camera-and-hub',
]);

const VALID_CODECS = new Set<MediaCodecId>([
  'pcm-f32le',
  'pcm-s24le',
  'pcm-s16le',
  'flac',
  'alac',
  'opus',
  'aac',
  'mp3',
  'vorbis',
  'ac3',
  'eac3',
  'dts',
  'pcmu',
  'pcma',
]);

const VALID_CHANNEL_MODES = new Set<DeviceChannelMode>(['auto', 'mono', 'stereo', 'multichannel']);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function clamp(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  return Number.isFinite(num) ? Math.max(min, Math.min(max, num)) : fallback;
}

function cleanStr(val: unknown, maxLen = 128): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : undefined;
}

export function sanitizeSavedMediaGroups(raw: unknown): Record<string, SavedMediaGroup> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, SavedMediaGroup> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (!isPlainObject(item) || key.length > 128) continue;
    const name = cleanStr(item.name, 80);
    if (!name) continue;
    const mode = VALID_MODES.has(item.mode as MediaGroupMode)
      ? (item.mode as MediaGroupMode)
      : 'duplicate';
    const layout = VALID_LAYOUTS.has(item.layout as ChannelLayoutId)
      ? (item.layout as ChannelLayoutId)
      : '2.0';
    const members: MediaGroupMember[] = [];
    if (Array.isArray(item.members)) {
      for (const m of item.members.slice(0, 32)) {
        if (!isPlainObject(m)) continue;
        const physicalDeviceId = cleanStr(m.physicalDeviceId, 160);
        if (!physicalDeviceId) continue;
        const assignedRoles = Array.isArray(m.assignedRoles)
          ? m.assignedRoles.filter((r): r is SpeakerRole => VALID_ROLES.has(r as SpeakerRole))
          : (['FL', 'FR'] as SpeakerRole[]);
        const proto = VALID_PROTOCOLS.has(m.protocolOverride as MediaProtocolId)
          ? (m.protocolOverride as MediaProtocolId)
          : undefined;
        members.push({
          physicalDeviceId,
          ...(cleanStr(m.endpointId, 160) ? { endpointId: cleanStr(m.endpointId, 160) } : {}),
          ...(proto ? { protocolOverride: proto } : {}),
          assignedRoles: assignedRoles.length > 0 ? assignedRoles : ['FL', 'FR'],
          volumeTrimDb: clamp(m.volumeTrimDb, -24, 12, 0),
          delayOffsetMs: clamp(m.delayOffsetMs, -500, 2000, 0),
          muted: Boolean(m.muted),
          ...(typeof m.crossoverHz === 'number' && Number.isFinite(m.crossoverHz)
            ? { crossoverHz: clamp(m.crossoverHz, 40, 250, 80) }
            : {}),
        });
      }
    }
    out[key] = {
      id: key,
      name,
      ...(cleanStr(item.roomId, 128) ? { roomId: cleanStr(item.roomId, 128) } : {}),
      ...(cleanStr(item.icon, 64) ? { icon: cleanStr(item.icon, 64) } : {}),
      mode,
      layout,
      masterVolumePct: Math.round(clamp(item.masterVolumePct, 0, 100, 50)),
      balance: clamp(item.balance, -1, 1, 0),
      ...(typeof item.exposeVirtualOsDevice === 'boolean'
        ? { exposeVirtualOsDevice: item.exposeVirtualOsDevice }
        : {}),
      ...(cleanStr(item.virtualDeviceName, 64)
        ? { virtualDeviceName: cleanStr(item.virtualDeviceName, 64) }
        : {}),
      members,
      updatedAt: clamp(item.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    };
  }
  return out;
}

export function sanitizeSavedMediaRoutes(raw: unknown): Record<string, SavedSystemAudioRoute> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, SavedSystemAudioRoute> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (!isPlainObject(item) || key.length > 128) continue;
    const virtualDeviceName = cleanStr(item.virtualDeviceName, 64) ?? 'Haus Audio';
    const destinationDeviceIds = Array.isArray(item.destinationDeviceIds)
      ? item.destinationDeviceIds
          .map((id) => cleanStr(id, 160))
          .filter((id): id is string => Boolean(id))
      : [];
    const profile = VALID_PROFILES.has(item.profile as PlaybackProfileId)
      ? (item.profile as PlaybackProfileId)
      : 'music';
    out[key] = {
      id: key,
      virtualDeviceName,
      destinationDeviceIds,
      ...(cleanStr(item.groupId, 128) ? { groupId: cleanStr(item.groupId, 128) } : {}),
      profile,
      autoReconnectLocal: item.autoReconnectLocal !== false,
      allowAuthorizedRemote: Boolean(item.allowAuthorizedRemote),
      updatedAt: clamp(item.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    };
  }
  return out;
}

export function sanitizeMediaReceivers(raw: unknown): Record<string, HubMediaReceiverConfig> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, HubMediaReceiverConfig> = {};
  for (const [hubId, item] of Object.entries(raw)) {
    if (!isPlainObject(item) || hubId.length > 128) continue;
    const friendlyName = cleanStr(item.friendlyName, 80) ?? 'Haus Hub';
    const airplayCategory = VALID_AIRPLAY_CATEGORIES.has(
      item.airplayCategory as AirPlayReceiverCategory,
    )
      ? (item.airplayCategory as AirPlayReceiverCategory)
      : 'speaker';
    const accessPolicy = VALID_ACCESS_POLICIES.has(item.accessPolicy as ReceiverAccessPolicy)
      ? (item.accessPolicy as ReceiverAccessPolicy)
      : 'home-members';
    const arbitrationPolicy = VALID_ARBITRATION.has(
      item.arbitrationPolicy as SessionArbitrationPolicy,
    )
      ? (item.arbitrationPolicy as SessionArbitrationPolicy)
      : 'prioritize-intercom';
    const intercomInterruptionBehavior = VALID_INTERRUPTION.has(
      item.intercomInterruptionBehavior as InterruptionBehavior,
    )
      ? (item.intercomInterruptionBehavior as InterruptionBehavior)
      : 'duck';
    const enabledProtocols = Array.isArray(item.enabledProtocols)
      ? item.enabledProtocols.filter((p): p is MediaProtocolId =>
          VALID_PROTOCOLS.has(p as MediaProtocolId),
        )
      : (['haus-native', 'airplay2', 'fcast', 'dlna'] as MediaProtocolId[]);

    const physicalOutputs: HubPhysicalOutputSlot[] | undefined = Array.isArray(item.physicalOutputs)
      ? item.physicalOutputs
          .slice(0, 16)
          .filter(isPlainObject)
          .flatMap((slot) => {
            const slotId = cleanStr(slot.id, 160);
            if (!slotId) return [];
            const channelMode = VALID_CHANNEL_MODES.has(slot.channelMode as DeviceChannelMode)
              ? (slot.channelMode as DeviceChannelMode)
              : 'auto';
            const assignedRoles = Array.isArray(slot.assignedRoles)
              ? slot.assignedRoles.filter((r): r is SpeakerRole =>
                  VALID_ROLES.has(r as SpeakerRole),
                )
              : (['FL', 'FR'] as SpeakerRole[]);
            const label = cleanStr(slot.label, 120);
            return [
              {
                id: slotId,
                ...(label ? { label } : {}),
                enabled: slot.enabled !== false,
                channelMode,
                assignedRoles:
                  assignedRoles.length > 0 ? assignedRoles : (['FL', 'FR'] as SpeakerRole[]),
                delayOffsetMs: clamp(slot.delayOffsetMs, 0, 1000, 0),
                gainTrimDb: clamp(slot.gainTrimDb, -24, 12, 0),
              },
            ];
          })
      : undefined;

    const outputLayout = VALID_LAYOUTS.has(item.outputLayout as ChannelLayoutId)
      ? (item.outputLayout as ChannelLayoutId)
      : undefined;

    const acceptedCodecs = Array.isArray(item.acceptedCodecs)
      ? item.acceptedCodecs.filter((c): c is MediaCodecId => VALID_CODECS.has(c as MediaCodecId))
      : undefined;

    const targetGroupId = cleanStr(item.targetGroupId, 128);

    out[hubId] = {
      hubId,
      enabled: item.enabled !== false,
      friendlyName,
      ...(cleanStr(item.roomId, 128) ? { roomId: cleanStr(item.roomId, 128) } : {}),
      hausIcon: cleanStr(item.hausIcon, 64) ?? 'speaker',
      airplayCategory,
      physicalOutputDeviceId: cleanStr(item.physicalOutputDeviceId, 160) ?? 'default',
      ...(physicalOutputs && physicalOutputs.length > 0 ? { physicalOutputs } : {}),
      ...(outputLayout ? { outputLayout } : {}),
      ...(acceptedCodecs && acceptedCodecs.length > 0 ? { acceptedCodecs } : {}),
      ...(targetGroupId ? { targetGroupId } : {}),
      ...(cleanStr(item.physicalInputDeviceId, 160)
        ? { physicalInputDeviceId: cleanStr(item.physicalInputDeviceId, 160) }
        : {}),
      defaultVolumePct: Math.round(clamp(item.defaultVolumePct, 0, 100, 45)),
      maxVolumePct: Math.round(clamp(item.maxVolumePct, 10, 100, 95)),
      accessPolicy,
      enabledProtocols,
      arbitrationPolicy,
      intercomInterruptionBehavior,
      duckingAttenuationDb: clamp(item.duckingAttenuationDb, 3, 36, 14),
      appleHomeEnabled: Boolean(item.appleHomeEnabled),
    };
  }
  return out;
}

export function sanitizeMediaCalibrations(raw: unknown): Record<string, EndpointCalibrationRecord> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, EndpointCalibrationRecord> = {};
  for (const [id, item] of Object.entries(raw)) {
    if (!isPlainObject(item) || id.length > 200) continue;
    const physicalDeviceId = cleanStr(item.physicalDeviceId, 160);
    const endpointId = cleanStr(item.endpointId, 160);
    const executionNodeId = cleanStr(item.executionNodeId, 128) ?? 'local';
    const protocol = VALID_PROTOCOLS.has(item.protocol as MediaProtocolId)
      ? (item.protocol as MediaProtocolId)
      : undefined;
    if (!physicalDeviceId || !endpointId || !protocol) continue;
    const calibratedVia =
      item.calibratedVia === 'microphone-assisted' || item.calibratedVia === 'protocol-reported'
        ? item.calibratedVia
        : 'manual';
    out[id] = {
      id,
      physicalDeviceId,
      endpointId,
      protocol,
      executionNodeId,
      measuredLatencyMs: clamp(item.measuredLatencyMs, 0, 5000, 0),
      manualOffsetMs: clamp(item.manualOffsetMs, -500, 2000, 0),
      gainTrimDb: clamp(item.gainTrimDb, -24, 12, 0),
      ...(typeof item.distanceMeters === 'number' && Number.isFinite(item.distanceMeters)
        ? { distanceMeters: clamp(item.distanceMeters, 0.1, 30, 2.0) }
        : {}),
      acousticDelayMs: clamp(item.acousticDelayMs, 0, 100, 0),
      calibratedVia,
      calibratedAt: clamp(item.calibratedAt, 0, Number.MAX_SAFE_INTEGER, 0),
      routeFingerprint:
        cleanStr(item.routeFingerprint, 400) ??
        buildCalibrationRouteFingerprint({
          physicalDeviceId,
          endpointId,
          protocol,
          executionNodeId,
        }),
    };
  }
  return out;
}

export function sanitizeCameraTalkbackTargets(
  raw: unknown,
): Record<string, CameraTalkbackDestinationConfig> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, CameraTalkbackDestinationConfig> = {};
  for (const [cameraEntityId, item] of Object.entries(raw)) {
    if (!isPlainObject(item) || cameraEntityId.length > 160) continue;
    const mode = VALID_TALKBACK_MODES.has(item.mode as CameraTalkbackDestinationMode)
      ? (item.mode as CameraTalkbackDestinationMode)
      : 'camera-native';
    out[cameraEntityId] = {
      cameraEntityId,
      mode,
      ...(cleanStr(item.targetHubId, 128) ? { targetHubId: cleanStr(item.targetHubId, 128) } : {}),
      ...(cleanStr(item.targetDeviceId, 160)
        ? { targetDeviceId: cleanStr(item.targetDeviceId, 160) }
        : {}),
      cameraMicAuthorized: Boolean(item.cameraMicAuthorized),
      speakerVolumePct: Math.round(clamp(item.speakerVolumePct, 0, 100, 75)),
    };
  }
  return out;
}
