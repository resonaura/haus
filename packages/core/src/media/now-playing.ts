/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { MediaCodecId, MediaProtocolId } from './types.js';

export type PlaybackActivityState =
  'playing' | 'paused' | 'buffering' | 'idle' | 'off' | 'standby' | 'unavailable';

export type MediaContentKind =
  'music' | 'movie' | 'tv' | 'podcast' | 'system-audio' | 'live-stream' | 'intercom' | 'unknown';

export interface RouteDiagnosticsSummary {
  readonly latencyMs: number;
  readonly jitterMs: number;
  readonly clockOffsetMs: number;
  readonly driftPpm: number;
  readonly packetLossPct: number;
  readonly bufferHealth: 'healthy' | 'underrun-risk' | 'recovering' | 'degraded';
  readonly transcoding: boolean;
  readonly bitPerfect: boolean;
  readonly cpuLoadPct?: number;
}

export interface UnifiedNowPlayingSession {
  readonly sessionId: string;
  readonly authoritativeSource: 'haus-session' | 'ha-entity' | 'protocol-receiver';
  readonly state: PlaybackActivityState;
  readonly mediaType: MediaContentKind;
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly artworkUrl?: string;
  readonly sourceApp?: string;
  readonly durationSec?: number;
  readonly positionSec?: number;
  readonly positionUpdatedAtMs?: number;
  readonly volumePct?: number;
  readonly muted: boolean;
  readonly sourceDeviceId?: string;
  readonly sourceDeviceName?: string;
  readonly destinationDeviceIds: readonly string[];
  readonly destinationNames: readonly string[];
  readonly roomId?: string;
  readonly roomName?: string;
  readonly groupId?: string;
  readonly groupName?: string;
  readonly activeProtocol?: MediaProtocolId;
  readonly formatSummary?: string;
  readonly codec?: MediaCodecId;
  readonly sampleRateHz?: number;
  readonly channels?: number;
  readonly supportedControls: {
    readonly playPause: boolean;
    readonly stop: boolean;
    readonly next: boolean;
    readonly previous: boolean;
    readonly seek: boolean;
    readonly volume: boolean;
    readonly mute: boolean;
    readonly selectSource: boolean;
    readonly group: boolean;
  };
  readonly routeHealth: 'healthy' | 'degraded' | 'reconnecting' | 'interrupted';
  readonly diagnostics?: RouteDiagnosticsSummary;
  readonly primaryEntityId?: string;
  readonly lastCommandCorrelationId?: string;
}

export interface HaMediaPlayerProjectionInput {
  readonly entityId: string;
  readonly physicalDeviceId: string;
  readonly deviceName: string;
  readonly roomId?: string;
  readonly roomName?: string;
  readonly state: string;
  readonly supportedFeatures: number;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/**
 * Interpolates current playback position locally from `(positionSec, positionUpdatedAtMs)`
 * without polling the device or triggering global state updates on every frame.
 */
export function interpolatePlaybackPosition(
  session: Pick<
    UnifiedNowPlayingSession,
    'state' | 'positionSec' | 'positionUpdatedAtMs' | 'durationSec'
  >,
  nowMs: number,
): number | undefined {
  if (session.positionSec === undefined || !Number.isFinite(session.positionSec)) {
    return undefined;
  }
  let pos = Math.max(0, session.positionSec);
  if (
    session.state === 'playing' &&
    session.positionUpdatedAtMs !== undefined &&
    Number.isFinite(session.positionUpdatedAtMs) &&
    nowMs > session.positionUpdatedAtMs
  ) {
    pos += (nowMs - session.positionUpdatedAtMs) / 1000;
  }
  if (session.durationSec !== undefined && session.durationSec > 0) {
    pos = Math.min(session.durationSec, pos);
  }
  return pos;
}

function parseTimestampMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function mapMediaContentKind(raw: unknown): MediaContentKind {
  if (typeof raw !== 'string') return 'unknown';
  const clean = raw.trim().toLowerCase();
  if (clean === 'music' || clean === 'track' || clean === 'song') return 'music';
  if (clean === 'movie' || clean === 'film') return 'movie';
  if (clean === 'tvshow' || clean === 'episode' || clean === 'tv' || clean === 'channel')
    return 'tv';
  if (clean === 'podcast') return 'podcast';
  if (clean === 'system' || clean === 'system-audio') return 'system-audio';
  return 'unknown';
}

export function projectHaMediaPlayerToNowPlaying(
  input: HaMediaPlayerProjectionInput,
): UnifiedNowPlayingSession | undefined {
  const rawState = input.state.trim().toLowerCase();
  const state: PlaybackActivityState =
    rawState === 'playing' ||
    rawState === 'paused' ||
    rawState === 'buffering' ||
    rawState === 'idle' ||
    rawState === 'off' ||
    rawState === 'standby'
      ? rawState
      : 'unavailable';

  // Never show stale Now Playing cards for powered-off, standby, idle, or unavailable devices
  // even when Home Assistant preserves old media_title/artist/artwork attributes.
  if (state === 'off' || state === 'standby' || state === 'unavailable' || state === 'idle') {
    return undefined;
  }

  const attrs = input.attributes;
  const title =
    typeof attrs.media_title === 'string' && attrs.media_title.trim()
      ? attrs.media_title.trim()
      : undefined;
  const artist =
    typeof attrs.media_artist === 'string' && attrs.media_artist.trim()
      ? attrs.media_artist.trim()
      : typeof attrs.media_series_title === 'string' && attrs.media_series_title.trim()
        ? attrs.media_series_title.trim()
        : undefined;
  const album =
    typeof attrs.media_album_name === 'string' && attrs.media_album_name.trim()
      ? attrs.media_album_name.trim()
      : undefined;
  const appName =
    typeof attrs.app_name === 'string' && attrs.app_name.trim()
      ? attrs.app_name.trim()
      : typeof attrs.source === 'string' && attrs.source.trim()
        ? attrs.source.trim()
        : undefined;

  const artworkUrl =
    typeof attrs.entity_picture_local === 'string' && attrs.entity_picture_local.trim()
      ? attrs.entity_picture_local.trim()
      : typeof attrs.entity_picture === 'string' && attrs.entity_picture.trim()
        ? attrs.entity_picture.trim()
        : undefined;

  const durationSec =
    typeof attrs.media_duration === 'number' &&
    Number.isFinite(attrs.media_duration) &&
    attrs.media_duration > 0
      ? attrs.media_duration
      : undefined;
  const positionSec =
    typeof attrs.media_position === 'number' &&
    Number.isFinite(attrs.media_position) &&
    attrs.media_position >= 0
      ? attrs.media_position
      : undefined;
  const positionUpdatedAtMs = parseTimestampMs(attrs.media_position_updated_at);
  const volumePct =
    typeof attrs.volume_level === 'number' && Number.isFinite(attrs.volume_level)
      ? Math.round(Math.max(0, Math.min(1, attrs.volume_level)) * 100)
      : undefined;
  const muted = Boolean(attrs.is_volume_muted);

  const f = input.supportedFeatures;
  const has = (bit: number) => (f & bit) === bit;
  const groupMembers = Array.isArray(attrs.group_members)
    ? attrs.group_members.filter((id): id is string => typeof id === 'string')
    : [];

  return {
    sessionId: `ha:${input.entityId}`,
    authoritativeSource: 'ha-entity',
    state,
    mediaType: mapMediaContentKind(attrs.media_content_type),
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
    ...(album ? { album } : {}),
    ...(artworkUrl ? { artworkUrl } : {}),
    ...(appName ? { sourceApp: appName } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(positionSec !== undefined ? { positionSec } : {}),
    ...(positionUpdatedAtMs !== undefined ? { positionUpdatedAtMs } : {}),
    ...(volumePct !== undefined ? { volumePct } : {}),
    muted,
    destinationDeviceIds: [input.physicalDeviceId],
    destinationNames: [input.deviceName],
    ...(input.roomId ? { roomId: input.roomId } : {}),
    ...(input.roomName ? { roomName: input.roomName } : {}),
    ...(groupMembers.length > 1 ? { groupId: `ha-group:${groupMembers[0]}` } : {}),
    supportedControls: {
      playPause: has(1) || has(16384),
      stop: has(4096),
      next: has(32),
      previous: has(16),
      seek: has(2),
      volume: has(4),
      mute: has(8),
      selectSource: has(2048),
      group: has(524288),
    },
    routeHealth: 'healthy',
    primaryEntityId: input.entityId,
  };
}

/**
 * Reconciles active Haus media graph sessions with Home Assistant `media_player` projections,
 * eliminating duplicate Now Playing cards when a Haus session is currently driving an HA device
 * while still enriching metadata (such as artwork or hardware volume) from the authoritative source.
 */
export function reconcileNowPlayingSessions(
  hausSessions: readonly UnifiedNowPlayingSession[],
  haProjections: readonly UnifiedNowPlayingSession[],
): readonly UnifiedNowPlayingSession[] {
  const claimedDeviceIds = new Set<string>();
  const claimedEntityIds = new Set<string>();
  const merged: UnifiedNowPlayingSession[] = [];

  for (const session of hausSessions) {
    if (
      session.state === 'off' ||
      session.state === 'standby' ||
      session.state === 'idle' ||
      session.state === 'unavailable'
    ) {
      continue;
    }
    for (const devId of session.destinationDeviceIds) claimedDeviceIds.add(devId);
    if (session.primaryEntityId) claimedEntityIds.add(session.primaryEntityId);

    const matchingHa = haProjections.find(
      (ha) =>
        (session.primaryEntityId && ha.primaryEntityId === session.primaryEntityId) ||
        ha.destinationDeviceIds.some((id) => session.destinationDeviceIds.includes(id)),
    );

    if (matchingHa) {
      merged.push({
        ...session,
        // Preserve Haus route/protocol/format authority while backfilling missing hardware volume or artwork if absent.
        artworkUrl: session.artworkUrl ?? matchingHa.artworkUrl,
        volumePct: session.volumePct ?? matchingHa.volumePct,
      });
    } else {
      merged.push(session);
    }
  }

  const seenHaGroups = new Set<string>();
  for (const ha of haProjections) {
    if (
      ha.state === 'off' ||
      ha.state === 'standby' ||
      ha.state === 'idle' ||
      ha.state === 'unavailable'
    ) {
      continue;
    }
    if (ha.primaryEntityId && claimedEntityIds.has(ha.primaryEntityId)) continue;
    if (ha.destinationDeviceIds.some((id) => claimedDeviceIds.has(id))) continue;
    if (ha.groupId) {
      if (seenHaGroups.has(ha.groupId)) continue;
      seenHaGroups.add(ha.groupId);
    }
    merged.push(ha);
  }

  return merged;
}
