/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  ChannelMatrixCell,
  ClockEstimate,
  ClockSyncSample,
  DspNodeConfig,
  MediaGraph,
  MediaGraphNode,
  MediaRouteExecutionStatus,
  PhysicalMediaDevice,
  PlaybackModeId,
} from '@haus/core/media';
import type { MediaGraphEngine, GroupSyncTelemetrySnapshot } from '@haus/media';
import type { RouteSyncFeedbackStats } from '../sync-engine.js';

export interface ActiveExecutedRouteHandle {
  readonly routeId: string;
  readonly graph: MediaGraph;
  readonly engine: MediaGraphEngine;
  readonly processingEngine: 'native-cpp' | 'ts-fallback';
  readonly status: MediaRouteExecutionStatus;
  readonly processedBlocks: number;
  readonly deliveredSinkFrames: Readonly<Record<string, number>>;
  readonly sinkStatuses: Readonly<Record<string, MediaRouteExecutionStatus>>;
  readonly sinkErrors: Readonly<Record<string, string>>;
  readonly ingestClockSample: (deviceId: string, sample: ClockSyncSample) => ClockEstimate;
  readonly getClockEstimate: (deviceId: string) => ClockEstimate | undefined;
  readonly getSyncTelemetry: () => GroupSyncTelemetrySnapshot;
  readonly getSyncFeedbackStats: () => RouteSyncFeedbackStats;
  readonly setPlaybackMode: (mode: PlaybackModeId) => GroupSyncTelemetrySnapshot;
  readonly setEndpointManualOffset: (
    deviceId: string,
    offsetMs: number,
  ) => GroupSyncTelemetrySnapshot;
  readonly applyCalibratedCompensations: (map: ReadonlyMap<string, number>) => void;
  readonly getLastRenderedReference: (sampleCount: number) => Float32Array | undefined;
  readonly updateSinkDsp: (deviceId: string, cfg: DspNodeConfig, instant?: boolean) => void;
  readonly updateSinkMatrix: (deviceId: string, cells: readonly ChannelMatrixCell[]) => void;
  readonly feedBlock: (
    planarChannels: readonly Float32Array[],
    frames: number,
    ptsUs: number,
  ) => void;
  readonly feedInterleaved: (
    interleaved: Float32Array,
    channels: number,
    ptsUs: number,
  ) => Promise<void>;
  readonly volumePct: number;
  readonly muted: boolean;
  readonly endpointVolumesPct: Readonly<Record<string, number>>;
  readonly endpointMuted: Readonly<Record<string, boolean>>;
  readonly setVolumePct: (volumePct: number, instant?: boolean) => Promise<void>;
  readonly setMuted: (muted: boolean, instant?: boolean) => Promise<void>;
  readonly setEndpointVolume: (
    deviceId: string,
    opts: { readonly volumePct?: number; readonly muted?: boolean; readonly instant?: boolean },
  ) => Promise<void>;
  readonly setGainAuthority: (deviceId: string, softwarePcm: boolean, instant?: boolean) => void;
  readonly flush: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export type RouteSinkFrameWriter = (
  device: PhysicalMediaDevice,
  node: MediaGraphNode,
  samples: Float32Array,
  frames: number,
  ptsUs: number,
) => void | Promise<void>;
