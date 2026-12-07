/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  CHANNEL_LAYOUT_ROLES,
  compileGroupToMediaGraph,
  type DeviceAudioProfile,
  type EndpointCalibrationRecord,
  type MediaGraph,
  type MediaMeterChannelLevel,
  type MediaMeterTelemetryEvent,
  type MediaRouteExecutionStatus,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
} from '@haus/core/media';
import { buildCalibratedEndpointLatenciesMap } from '../sync-engine.js';

export function computeAggregateRouteStatus(
  sinkStatuses: Readonly<Record<string, MediaRouteExecutionStatus>>,
  targetIds: readonly string[],
  fallback: MediaRouteExecutionStatus,
): MediaRouteExecutionStatus {
  if (targetIds.length === 0) return fallback;
  const states = targetIds.map((id) => sinkStatuses[id] ?? fallback);
  if (states.every((s) => s === 'stopped')) return 'stopped';
  if (states.every((s) => s === 'failed')) return 'failed';
  if (
    states.some((s) => s === 'failed') &&
    states.some((s) => s === 'playing' || s === 'transmitting')
  ) {
    return 'degraded';
  }
  if (states.some((s) => s === 'playing')) return 'playing';
  if (states.some((s) => s === 'transmitting')) return 'transmitting';
  if (states.some((s) => s === 'reconnecting')) return 'reconnecting';
  if (states.some((s) => s === 'buffering')) return 'buffering';
  if (states.some((s) => s === 'negotiating')) return 'negotiating';
  return fallback;
}

export function linearToDbfs(v: number): number {
  return v <= 1e-6 ? -120 : Math.max(-120, 20 * Math.log10(v));
}

export function computeRouteMeterEvent(
  routeId: string,
  interleaved: Float32Array,
  channels: number,
  frames: number,
  driftPpm?: number,
): MediaMeterTelemetryEvent {
  const chCount = Math.max(1, channels);
  const channelLevels: MediaMeterChannelLevel[] = [];
  let maxPeak = 0;
  let totalSq = 0;
  for (let c = 0; c < chCount; c++) {
    let peak = 0;
    let sumSq = 0;
    for (let f = 0; f < frames; f++) {
      const s = interleaved[f * chCount + c] ?? 0;
      const abs = Math.abs(s);
      if (abs > peak) peak = abs;
      sumSq += s * s;
    }
    const rms = frames > 0 ? Math.sqrt(sumSq / frames) : 0;
    if (peak > maxPeak) maxPeak = peak;
    totalSq += sumSq;
    channelLevels.push({ peak: Math.min(1, peak), rms: Math.min(1, rms) });
  }
  const overallRms = frames * chCount > 0 ? Math.sqrt(totalSq / (frames * chCount)) : 0;
  return {
    routeId,
    timestampMs: Date.now(),
    active: maxPeak > 1e-4,
    channels: channelLevels,
    peakDbfs: linearToDbfs(maxPeak),
    rmsDbfs: linearToDbfs(overallRms),
    ...(driftPpm !== undefined ? { driftPpm } : {}),
  };
}

export function buildCompiledRouteGraph(input: {
  readonly routeId: string;
  readonly coordinatorHubId: string;
  readonly sourceLabel: string;
  readonly targets: readonly PhysicalMediaDevice[];
  readonly savedGroup?: SavedMediaGroup;
  readonly calibrations?: Readonly<Record<string, EndpointCalibrationRecord>>;
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
}): MediaGraph {
  const byId = new Map(input.targets.map((t) => [t.id, t]));
  const baseGroup: SavedMediaGroup =
    input.savedGroup ??
    ({
      id: `adhoc-${input.routeId}`,
      name: 'Active Route',
      mode: 'duplicate',
      layout: '2.0',
      masterVolumePct: 25,
      balance: 0,
      members: input.targets.map((t) => ({
        physicalDeviceId: t.id,
        assignedRoles: ['FL', 'FR'],
        volumeTrimDb: 0,
        delayOffsetMs: 0,
        muted: false,
      })),
      updatedAt: Date.now(),
    } satisfies SavedMediaGroup);

  const endpointCalibrationsMs = buildCalibratedEndpointLatenciesMap({
    targets: input.targets,
    calibrations: input.calibrations,
    hubId: input.coordinatorHubId,
  });
  const sourceChannels =
    baseGroup.layout !== 'custom' ? CHANNEL_LAYOUT_ROLES[baseGroup.layout].length : 2;
  return compileGroupToMediaGraph({
    sessionId: input.routeId,
    sourceNodeId: `src:${input.routeId}`,
    sourceLabel: input.sourceLabel,
    sourceExecutionNodeId: input.coordinatorHubId,
    sourceFormat: {
      codec: 'pcm-f32le',
      sampleFormat: 'f32le',
      sampleRate: 48000,
      channels: sourceChannels,
      layout: baseGroup.layout,
    },
    group: baseGroup,
    devicesById: byId,
    endpointCalibrationsMs,
    deviceProfiles: input.deviceProfiles,
  }).graph;
}
