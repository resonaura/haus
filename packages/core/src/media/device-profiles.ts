/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { DeviceChannelMode, PhysicalMediaDevice } from './types.js';

export interface DeviceAudioProfile {
  readonly deviceId: string;
  readonly channelMode: DeviceChannelMode;
  /** Explicit channel count override when `channelMode === 'multichannel'` (4..12) or inferred. */
  readonly channelCount?: number;
  /** Optional persistent gain trim in dB (-24..+12). */
  readonly gainTrimDb?: number;
  /** Optional persistent manual delay offset in ms (-500..+2000). */
  readonly delayOffsetMs?: number;
  /** Optional OS audio sink selector override for Hub physical outputs. */
  readonly physicalOutputId?: string;
  readonly updatedAt: number;
}

export interface ResolvedDeviceChannelCapability {
  readonly effectiveMode: Exclude<DeviceChannelMode, 'auto'>;
  readonly effectiveChannels: number;
  readonly inferredDefaultMode: Exclude<DeviceChannelMode, 'auto'>;
  readonly inferredDefaultChannels: number;
  readonly reason: string;
  readonly userConfigured: boolean;
  readonly isSmartMonoSilhouette: boolean;
}

const VALID_CHANNEL_MODES = new Set<DeviceChannelMode>(['auto', 'mono', 'stereo', 'multichannel']);

const STEREO_PAIR_RE = /\b(stereo\s*pair|pair|left\s*&\s*right|2\.0|duo)\b/i;
const APPLE_MONO_SPEAKER_RE = /\bhomepod(\s*mini)?\b/i;
const GOOGLE_STEREO_SPEAKER_RE = /\b(home\s*max|nest\s*hub\s*max)\b/i;
const GOOGLE_MONO_SPEAKER_RE =
  /\b(google\s*home|google\s*nest|nest\s*(mini|audio|hub|wifi\s*point)|home\s*mini)\b/i;
const OTHER_MONO_SMART_RE =
  /\b(echo\s*(dot|pop|spot|show\s*5)?|sonos\s*(one|sl|roam|move|era\s*100)|symfonisk|jbl\s*(go|clip|flip))\b/i;

function maxAdvertisedEndpointChannels(device: Pick<PhysicalMediaDevice, 'endpoints'>): number {
  let maxCh = 0;
  for (const ep of device.endpoints) {
    if (typeof ep.maxChannels === 'number' && Number.isFinite(ep.maxChannels)) {
      maxCh = Math.max(maxCh, Math.round(ep.maxChannels));
    }
  }
  return maxCh;
}

/**
 * Infers realistic mono / stereo / multichannel defaults for a device before any user override:
 * - Single Apple HomePod / HomePod mini -> mono (1 ch) unless explicitly a stereo pair
 * - Single Google Home / Nest speakers -> mono (1 ch), except Home Max / Nest Hub Max (stereo)
 * - Bluetooth speakers -> stereo default (2 ch), configurable by user depending on hardware
 * - Physical Hub outputs -> hardware-reported channels, configurable by user
 * - Subwoofers & cameras -> mono (1 ch)
 */
export function inferDefaultDeviceChannelCapability(
  device: Pick<
    PhysicalMediaDevice,
    'name' | 'category' | 'manufacturer' | 'model' | 'preferredProtocol' | 'endpoints'
  >,
): Omit<ResolvedDeviceChannelCapability, 'effectiveMode' | 'effectiveChannels' | 'userConfigured'> {
  const hay = `${device.manufacturer ?? ''} ${device.model ?? ''} ${device.name}`.trim();
  const advertisedCh = maxAdvertisedEndpointChannels(device);
  const isPairedName = STEREO_PAIR_RE.test(hay);

  if (device.category === 'subwoofer') {
    return {
      inferredDefaultMode: 'mono',
      inferredDefaultChannels: 1,
      reason: 'Subwoofer (dedicated LFE mono)',
      isSmartMonoSilhouette: false,
    };
  }

  if (device.category === 'camera') {
    return {
      inferredDefaultMode: 'mono',
      inferredDefaultChannels: 1,
      reason: 'Camera talkback speaker (mono)',
      isSmartMonoSilhouette: false,
    };
  }

  if (APPLE_MONO_SPEAKER_RE.test(hay)) {
    if (isPairedName) {
      return {
        inferredDefaultMode: 'stereo',
        inferredDefaultChannels: 2,
        reason: 'Apple HomePod stereo pair (2 ch)',
        isSmartMonoSilhouette: true,
      };
    }
    return {
      inferredDefaultMode: 'mono',
      inferredDefaultChannels: 1,
      reason: 'Single Apple HomePod speaker (mono by default; configurable)',
      isSmartMonoSilhouette: true,
    };
  }

  if (GOOGLE_STEREO_SPEAKER_RE.test(hay)) {
    return {
      inferredDefaultMode: 'stereo',
      inferredDefaultChannels: 2,
      reason: 'Google stereo speaker (2 ch)',
      isSmartMonoSilhouette: false,
    };
  }

  if (GOOGLE_MONO_SPEAKER_RE.test(hay)) {
    if (isPairedName) {
      return {
        inferredDefaultMode: 'stereo',
        inferredDefaultChannels: 2,
        reason: 'Google Nest/Home stereo pair (2 ch)',
        isSmartMonoSilhouette: true,
      };
    }
    return {
      inferredDefaultMode: 'mono',
      inferredDefaultChannels: 1,
      reason: 'Single Google Home/Nest speaker (mono by default; configurable)',
      isSmartMonoSilhouette: true,
    };
  }

  if (OTHER_MONO_SMART_RE.test(hay) && !isPairedName) {
    return {
      inferredDefaultMode: 'mono',
      inferredDefaultChannels: 1,
      reason: 'Single compact smart speaker (mono by default; configurable)',
      isSmartMonoSilhouette: true,
    };
  }

  const primaryProto = device.preferredProtocol ?? device.endpoints[0]?.protocol;
  if (primaryProto === 'physical') {
    if (advertisedCh === 1) {
      return {
        inferredDefaultMode: 'mono',
        inferredDefaultChannels: 1,
        reason: 'Physical Hub audio output (1 ch hardware; configurable)',
        isSmartMonoSilhouette: false,
      };
    }
    if (advertisedCh >= 4) {
      return {
        inferredDefaultMode: 'multichannel',
        inferredDefaultChannels: Math.min(12, advertisedCh),
        reason: `Physical Hub audio output (${Math.min(12, advertisedCh)} ch hardware; configurable)`,
        isSmartMonoSilhouette: false,
      };
    }
    return {
      inferredDefaultMode: 'stereo',
      inferredDefaultChannels: 2,
      reason: 'Physical Hub audio output (stereo default; configurable)',
      isSmartMonoSilhouette: false,
    };
  }

  if (primaryProto === 'bluetooth') {
    return {
      inferredDefaultMode: 'stereo',
      inferredDefaultChannels: 2,
      reason: 'Bluetooth A2DP (hardware-dependent; switch to mono for single speaker)',
      isSmartMonoSilhouette: false,
    };
  }

  if (
    (device.category === 'receiver' ||
      device.category === 'soundbar' ||
      device.category === 'tv') &&
    advertisedCh >= 4
  ) {
    return {
      inferredDefaultMode: 'multichannel',
      inferredDefaultChannels: Math.min(12, advertisedCh),
      reason: `${device.category === 'receiver' ? 'AV Receiver' : 'Multichannel audio'} (${Math.min(12, advertisedCh)} ch)`,
      isSmartMonoSilhouette: false,
    };
  }

  return {
    inferredDefaultMode: 'stereo',
    inferredDefaultChannels: 2,
    reason: 'Stereo speaker (2 ch default; configurable)',
    isSmartMonoSilhouette: false,
  };
}

/**
 * Resolves the effective channel capability for a device after applying any Hub-persisted
 * `DeviceAudioProfile` override.
 */
export function resolveDeviceChannelCapability(
  device: Pick<
    PhysicalMediaDevice,
    'name' | 'category' | 'manufacturer' | 'model' | 'preferredProtocol' | 'endpoints'
  >,
  profile?: DeviceAudioProfile,
): ResolvedDeviceChannelCapability {
  const inferred = inferDefaultDeviceChannelCapability(device);
  if (!profile || profile.channelMode === 'auto') {
    return {
      ...inferred,
      effectiveMode: inferred.inferredDefaultMode,
      effectiveChannels: inferred.inferredDefaultChannels,
      userConfigured: false,
    };
  }

  if (profile.channelMode === 'mono') {
    return {
      ...inferred,
      effectiveMode: 'mono',
      effectiveChannels: 1,
      reason: 'Configured as Mono (1 ch) on Hub',
      userConfigured: true,
    };
  }

  if (profile.channelMode === 'stereo') {
    return {
      ...inferred,
      effectiveMode: 'stereo',
      effectiveChannels: 2,
      reason: 'Configured as Stereo (2 ch) on Hub',
      userConfigured: true,
    };
  }

  const ch =
    typeof profile.channelCount === 'number' && Number.isFinite(profile.channelCount)
      ? Math.max(4, Math.min(12, Math.round(profile.channelCount)))
      : Math.max(4, inferred.inferredDefaultChannels);
  return {
    ...inferred,
    effectiveMode: 'multichannel',
    effectiveChannels: ch,
    reason: `Configured as Multichannel (${ch} ch) on Hub`,
    userConfigured: true,
  };
}

function clampProfileNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function sanitizeMediaDeviceProfiles(raw: unknown): Record<string, DeviceAudioProfile> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, DeviceAudioProfile> = {};
  for (const [deviceId, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const cleanId = deviceId.trim();
    if (!cleanId || cleanId.length > 160) continue;
    const rec = item as Record<string, unknown>;
    const channelMode = VALID_CHANNEL_MODES.has(rec.channelMode as DeviceChannelMode)
      ? (rec.channelMode as DeviceChannelMode)
      : 'auto';
    const channelCount =
      typeof rec.channelCount === 'number' && Number.isFinite(rec.channelCount)
        ? Math.max(1, Math.min(12, Math.round(rec.channelCount)))
        : undefined;
    const gainTrimDb =
      typeof rec.gainTrimDb === 'number' && Number.isFinite(rec.gainTrimDb)
        ? clampProfileNum(rec.gainTrimDb, -24, 12, 0)
        : undefined;
    const delayOffsetMs =
      typeof rec.delayOffsetMs === 'number' && Number.isFinite(rec.delayOffsetMs)
        ? clampProfileNum(rec.delayOffsetMs, -500, 2000, 0)
        : undefined;
    const physicalOutputId =
      typeof rec.physicalOutputId === 'string' && rec.physicalOutputId.trim().length > 0
        ? rec.physicalOutputId.trim().slice(0, 160)
        : undefined;
    out[cleanId] = {
      deviceId: cleanId,
      channelMode,
      ...(channelCount !== undefined ? { channelCount } : {}),
      ...(gainTrimDb !== undefined ? { gainTrimDb } : {}),
      ...(delayOffsetMs !== undefined ? { delayOffsetMs } : {}),
      ...(physicalOutputId ? { physicalOutputId } : {}),
      updatedAt: clampProfileNum(rec.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0),
    };
  }
  return out;
}
