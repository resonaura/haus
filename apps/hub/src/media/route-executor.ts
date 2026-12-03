/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  type ChannelMatrixCell,
  type ClockEstimate,
  type ClockSyncSample,
  type DspNodeConfig,
  type EndpointCalibrationRecord,
  type MediaGraph,
  type MediaGraphNode,
  type MediaMeterTelemetryEvent,
  type MediaRouteExecutionStatus,
  type PhysicalMediaDevice,
  type PlaybackModeId,
  type SavedMediaGroup,
} from '@haus/core/media';
import { AdaptiveClockFollower, MediaGraphEngine, type GroupSyncTelemetrySnapshot } from '@haus/media';
import { NativeRouteDspPipeline } from './native-route-pipeline.js';
import type { MediaSenderSessionPool, PooledRouteSinkBinding } from './sender-pool.js';
import { RouteGainController } from './sync/gain.js';
import { buildCompiledRouteGraph, computeAggregateRouteStatus, computeRouteMeterEvent } from './sync/graph-helpers.js';
import { HubRouteSyncManager, type RouteSyncFeedbackStats } from './sync-engine.js';

export type { MediaRouteExecutionStatus };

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
  readonly setEndpointManualOffset: (deviceId: string, offsetMs: number) => GroupSyncTelemetrySnapshot;
  readonly applyCalibratedCompensations: (map: ReadonlyMap<string, number>) => void;
  readonly getLastRenderedReference: (sampleCount: number) => Float32Array | undefined;
  readonly updateSinkDsp: (deviceId: string, cfg: DspNodeConfig, instant?: boolean) => void;
  readonly updateSinkMatrix: (deviceId: string, cells: readonly ChannelMatrixCell[]) => void;
  readonly feedBlock: (planarChannels: readonly Float32Array[], frames: number, ptsUs: number) => void;
  readonly feedInterleaved: (interleaved: Float32Array, channels: number, ptsUs: number) => Promise<void>;
  readonly volumePct: number;
  readonly muted: boolean;
  readonly endpointVolumesPct: Readonly<Record<string, number>>;
  readonly endpointMuted: Readonly<Record<string, boolean>>;
  readonly setVolumePct: (volumePct: number, instant?: boolean) => Promise<void>;
  readonly setMuted: (muted: boolean, instant?: boolean) => Promise<void>;
  readonly setEndpointVolume: (deviceId: string, opts: { readonly volumePct?: number; readonly muted?: boolean; readonly instant?: boolean }) => Promise<void>;
  readonly setGainAuthority: (deviceId: string, softwarePcm: boolean, instant?: boolean) => void;
  readonly flush: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export type RouteSinkFrameWriter = (device: PhysicalMediaDevice, node: MediaGraphNode, samples: Float32Array, frames: number, ptsUs: number) => void | Promise<void>;

/**
 * Compiles group channel mappings, spatial/DSP filters, calibration delays, and closed-loop
 * per-endpoint clock drift compensation into a live `MediaGraphEngine`, optionally wired to
 * `MediaSenderSessionPool` for real protocol transmission.
 */
export function startMediaRouteExecution(input: {
  readonly routeId: string;
  readonly coordinatorHubId: string;
  readonly sourceLabel: string;
  readonly targets: readonly PhysicalMediaDevice[];
  readonly savedGroup?: SavedMediaGroup;
  readonly calibrations?: Readonly<Record<string, EndpointCalibrationRecord>>;
  readonly sinkBindings?: ReadonlyMap<string, PooledRouteSinkBinding>;
  readonly senderPool?: MediaSenderSessionPool;
  readonly nativePipeline?: NativeRouteDspPipeline;
  readonly precompiledGraph?: MediaGraph;
  readonly initialVolumePct?: number;
  readonly initialMuted?: boolean;
  readonly gainAuthority?: 'auto' | 'software-pcm';
  readonly initialSinkStatuses?: Readonly<Record<string, MediaRouteExecutionStatus>>;
  readonly initialSinkErrors?: Readonly<Record<string, string>>;
  readonly onSinkFrame?: RouteSinkFrameWriter;
  readonly onStatusChange?: (status: MediaRouteExecutionStatus, sinkStatuses: Readonly<Record<string, MediaRouteExecutionStatus>>, sinkErrors: Readonly<Record<string, string>>) => void;
  readonly onMeter?: (event: MediaMeterTelemetryEvent) => void;
}): ActiveExecutedRouteHandle {
  const byId = new Map(input.targets.map((t) => [t.id, t]));
  const targetIds = input.targets.map((t) => t.id);
  const graph = input.precompiledGraph ?? buildCompiledRouteGraph(input);
  const engine = new MediaGraphEngine(graph);
  const nativePipeline = input.nativePipeline;
  const syncManager = new HubRouteSyncManager({
    routeId: input.routeId,
    coordinatorHubId: input.coordinatorHubId,
    targets: input.targets,
    calibrations: input.calibrations,
    nativePipeline,
  });
  const gainCtrl = new RouteGainController({
    targets: input.targets,
    savedGroup: input.savedGroup,
    initialVolumePct: input.initialVolumePct,
    initialMuted: input.initialMuted,
    gainAuthority: input.gainAuthority,
    nativePipeline,
    sinkBindings: input.sinkBindings,
  });
  void gainCtrl.applyInitial(false);
  const feedbackUnsubs: Array<() => void> = [];
  for (const b of input.sinkBindings?.values() ?? []) {
    const u = b.subscribeTimingFeedback?.((ev) => syncManager.handleSinkTimingFeedback(ev));
    if (u) feedbackUnsubs.push(u);
  }
  const processingEngine: 'native-cpp' | 'ts-fallback' = nativePipeline ? 'native-cpp' : 'ts-fallback';
  const followers = new Map<string, AdaptiveClockFollower>();
  for (const node of graph.nodes) {
    if (node.kind === 'sink' && node.physicalDeviceId) {
      followers.set(node.physicalDeviceId, new AdaptiveClockFollower(node.format.channels, node.format.sampleRate, node.format.sampleRate));
    }
  }

  const deliveredSinkFrames: Record<string, number> = {};
  const sinkStatuses: Record<string, MediaRouteExecutionStatus> = { ...input.initialSinkStatuses };
  const sinkErrors: Record<string, string> = { ...input.initialSinkErrors };
  let currentStatus: MediaRouteExecutionStatus = computeAggregateRouteStatus(sinkStatuses, targetIds, 'connecting');
  let stopped = false;
  let lastMeterAtMs = 0;
  let nativeBlocksProcessed = 0;
  const pendingWrites = new Set<Promise<void>>();

  const echoRefCapacity = 48_000;
  const echoRefRing = new Float32Array(echoRefCapacity);
  let echoRefWritePos = 0;
  let echoRefFilled = 0;

  const setStatus = (next: MediaRouteExecutionStatus) => {
    if (currentStatus === next) return;
    currentStatus = next;
    input.onStatusChange?.(next, sinkStatuses, sinkErrors);
  };
  input.onStatusChange?.(currentStatus, sinkStatuses, sinkErrors);

  const pushEchoReference = (interleaved: Float32Array, channels: number, frames: number) => {
    const ch = Math.max(1, channels);
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      for (let c = 0; c < ch; c++) sum += interleaved[f * ch + c] ?? 0;
      echoRefRing[echoRefWritePos] = sum / ch;
      echoRefWritePos = (echoRefWritePos + 1) % echoRefCapacity;
      if (echoRefFilled < echoRefCapacity) echoRefFilled++;
    }
  };

  const emitSinkOutput = (dev: PhysicalMediaDevice, node: MediaGraphNode, finalSamples: Float32Array, finalFrames: number, outPtsUs: number, writeTasks: Promise<void>[]) => {
    const binding = input.sinkBindings?.get(dev.id);
    if (binding) {
      const emittedPtsUs = syncManager.computeEmittedWaveformPtsUs(dev.id, outPtsUs);
      const task = binding
        .writeFrame(finalSamples, finalFrames, emittedPtsUs)
        .then(() => {
          const st = binding.state();
          deliveredSinkFrames[dev.id] = (deliveredSinkFrames[dev.id] ?? 0) + finalFrames;
          sinkStatuses[dev.id] = st.status;
          setStatus(computeAggregateRouteStatus(sinkStatuses, targetIds, currentStatus));
        })
        .catch((err: unknown) => {
          sinkErrors[dev.id] = err instanceof Error ? err.message : 'sink_write_failed';
          sinkStatuses[dev.id] = 'failed';
          setStatus(computeAggregateRouteStatus(sinkStatuses, targetIds, 'failed'));
        });
      pendingWrites.add(task);
      void task.finally(() => pendingWrites.delete(task));
      writeTasks.push(task);
    } else if (!input.sinkBindings) {
      deliveredSinkFrames[dev.id] = (deliveredSinkFrames[dev.id] ?? 0) + finalFrames;
      sinkStatuses[dev.id] = 'transmitting';
      setStatus(computeAggregateRouteStatus(sinkStatuses, targetIds, 'transmitting'));
    }

    if (input.onSinkFrame) {
      try {
        const maybePromise = input.onSinkFrame(dev, node, finalSamples, finalFrames, outPtsUs);
        if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
          const tracked = (maybePromise as Promise<void>).catch((err: unknown) => {
            sinkErrors[dev.id] = err instanceof Error ? err.message : 'sink_write_failed';
          });
          pendingWrites.add(tracked);
          void tracked.finally(() => pendingWrites.delete(tracked));
          writeTasks.push(tracked);
        }
      } catch (err: unknown) {
        sinkErrors[dev.id] = err instanceof Error ? err.message : 'sink_write_failed';
      }
    }
  };

  const dispatchInterleaved = (interleaved: Float32Array, channels: number, ptsUs: number): Promise<void>[] => {
    const frames = Math.floor(interleaved.length / Math.max(1, channels));
    if (stopped || frames <= 0) return [];
    pushEchoReference(interleaved, channels, frames);
    const now = Date.now();
    if (input.onMeter && now - lastMeterAtMs >= 100) {
      lastMeterAtMs = now;
      const firstFollower = followers.values().next().value;
      input.onMeter(computeRouteMeterEvent(input.routeId, interleaved, channels, frames, firstFollower?.currentEstimate()?.driftPpm));
    }

    if (nativePipeline) {
      const task = nativePipeline.processAllSinks(interleaved, ptsUs).then(async (outputs) => {
        if (stopped) return;
        nativeBlocksProcessed++;
        const tasks: Promise<void>[] = [];
        for (const item of outputs) {
          const dev = byId.get(item.worker.deviceId);
          if (!dev) continue;
          emitSinkOutput(dev, item.worker.sinkNode, item.samples, item.frames, ptsUs, tasks);
        }
        if (tasks.length > 0) await Promise.all(tasks);
      });
      pendingWrites.add(task);
      void task.finally(() => pendingWrites.delete(task));
      return [task];
    }

    const writeTasks: Promise<void>[] = [];
    const sourceBuffers = new Map<string, Float32Array>([[`src:${input.routeId}`, interleaved]]);
    engine.processQuantum(sourceBuffers, ptsUs, (node, samples, outFrames, outPtsUs) => {
      const targetId = node.physicalDeviceId;
      if (!targetId) return;
      const dev = byId.get(targetId);
      if (!dev) return;
      const follower = followers.get(dev.id);
      const est = follower?.currentEstimate();
      let finalSamples = samples;
      let finalFrames = outFrames;
      if (follower && est && est.sampleCount >= 4 && Math.abs(est.driftPpm) >= 0.5) {
        finalSamples = follower.processDriftCompensated(samples);
        finalFrames = Math.floor(finalSamples.length / Math.max(1, node.format.channels));
      }
      const swGain = gainCtrl.getSoftwareLinearGain(dev.id);
      if (swGain < 0.9999) {
        const scaled = new Float32Array(finalSamples.length);
        for (let i = 0; i < finalSamples.length; i++) scaled[i] = finalSamples[i]! * swGain;
        finalSamples = scaled;
      }
      emitSinkOutput(dev, node, finalSamples, finalFrames, outPtsUs, writeTasks);
    });
    return writeTasks;
  };

  const handle: ActiveExecutedRouteHandle = {
    routeId: input.routeId,
    graph,
    engine,
    processingEngine,
    get status() {
      return currentStatus;
    },
    get processedBlocks() {
      return nativePipeline ? nativeBlocksProcessed : engine.telemetry().processedBlocks;
    },
    deliveredSinkFrames,
    sinkStatuses,
    sinkErrors,
    ingestClockSample(deviceId: string, sample: ClockSyncSample): ClockEstimate {
      const existing = followers.get(deviceId);
      const follower = existing ?? new AdaptiveClockFollower(2, 48000, 48000);
      if (!existing) followers.set(deviceId, follower);
      follower.ingestClockSample(sample);
      const est = syncManager.ingestClockSample(deviceId, sample);
      if (nativePipeline && est.sampleCount >= 4 && Math.abs(est.driftPpm) >= 0.5) {
        nativePipeline.updateSinkDriftPpm(deviceId, est.driftPpm);
      }
      return est;
    },
    getClockEstimate(deviceId: string): ClockEstimate | undefined {
      return followers.get(deviceId)?.currentEstimate();
    },
    getSyncTelemetry() {
      return syncManager.snapshot();
    },
    getSyncFeedbackStats() {
      return syncManager.getFeedbackStats();
    },
    setPlaybackMode(mode: PlaybackModeId) {
      return syncManager.setPlaybackMode(mode);
    },
    setEndpointManualOffset(deviceId: string, offsetMs: number) {
      return syncManager.setManualOffset(deviceId, offsetMs);
    },
    applyCalibratedCompensations(map: ReadonlyMap<string, number>) {
      syncManager.applyCalibratedCompensations(map);
    },
    getLastRenderedReference(sampleCount: number): Float32Array | undefined {
      if (echoRefFilled === 0 || sampleCount <= 0) return undefined;
      const n = Math.min(sampleCount, echoRefFilled);
      const out = new Float32Array(n);
      let readPos = (echoRefWritePos - n + echoRefCapacity) % echoRefCapacity;
      for (let i = 0; i < n; i++) {
        out[i] = echoRefRing[readPos]!;
        readPos = (readPos + 1) % echoRefCapacity;
      }
      return out;
    },
    updateSinkDsp(deviceId: string, cfg: DspNodeConfig, instant = false) {
      nativePipeline?.updateSinkDsp(deviceId, cfg, instant);
    },
    updateSinkMatrix(deviceId: string, cells: readonly ChannelMatrixCell[]) {
      nativePipeline?.updateSinkMatrix(deviceId, cells);
    },
    feedBlock(planarChannels: readonly Float32Array[], frames: number, ptsUs: number) {
      if (stopped || frames <= 0 || planarChannels.length === 0) return;
      const ch = planarChannels.length;
      const interleaved = new Float32Array(frames * ch);
      for (let f = 0; f < frames; f++) {
        for (let c = 0; c < ch; c++) interleaved[f * ch + c] = planarChannels[c]![f] ?? 0;
      }
      void dispatchInterleaved(interleaved, ch, ptsUs);
    },
    async feedInterleaved(interleaved: Float32Array, channels: number, ptsUs: number) {
      const tasks = dispatchInterleaved(interleaved, channels, ptsUs);
      if (tasks.length > 0) await Promise.all(tasks);
    },
    get volumePct() {
      return gainCtrl.getMasterVolumePct();
    },
    get muted() {
      return gainCtrl.isMasterMuted();
    },
    get endpointVolumesPct() {
      return gainCtrl.getEndpointVolumesPct();
    },
    get endpointMuted() {
      return gainCtrl.getEndpointMuted();
    },
    async setVolumePct(volumePct: number, instant = false) {
      await gainCtrl.setMasterVolumePct(volumePct, instant);
    },
    async setMuted(muted: boolean, instant = false) {
      await gainCtrl.setMasterMuted(muted, instant);
    },
    async setEndpointVolume(deviceId, opts) {
      await gainCtrl.setEndpointVolume(deviceId, opts);
    },
    setGainAuthority(deviceId: string, softwarePcm: boolean, instant = false) {
      gainCtrl.setSoftwareGainAuthority(deviceId, softwarePcm, instant);
    },
    async flush() {
      if (pendingWrites.size > 0) await Promise.all(pendingWrites);
      if (input.sinkBindings) await Promise.all([...input.sinkBindings.values()].map((b) => b.flush().catch(() => undefined)));
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const unsub of feedbackUnsubs) unsub();
      feedbackUnsubs.length = 0;
      if (pendingWrites.size > 0) await Promise.all(pendingWrites);
      await nativePipeline?.close();
      if (input.senderPool) await input.senderPool.releaseRoute(input.routeId);
      for (const id of targetIds) sinkStatuses[id] = 'stopped';
      input.onMeter?.({
        routeId: input.routeId,
        timestampMs: Date.now(),
        active: false,
        channels: [],
        peakDbfs: -120,
        rmsDbfs: -120,
      });
      setStatus('stopped');
    },
  };
  return handle;
}

/**
 * Production route starter: acquires real pooled protocol sender sessions and native C++ DSP
 * pipe workers (`NativeRouteDspPipeline` -> `haus-media-output --dsp-pipe`) BEFORE returning.
 */
export async function startProductionMediaRouteExecution(input: {
  readonly routeId: string;
  readonly coordinatorHubId: string;
  readonly sourceLabel: string;
  readonly targets: readonly PhysicalMediaDevice[];
  readonly savedGroup?: SavedMediaGroup;
  readonly calibrations?: Readonly<Record<string, EndpointCalibrationRecord>>;
  readonly initialVolumePct?: number;
  readonly initialMuted?: boolean;
  readonly gainAuthority?: 'auto' | 'software-pcm';
  readonly senderPool: MediaSenderSessionPool;
  readonly onStatusChange?: (status: MediaRouteExecutionStatus, sinkStatuses: Readonly<Record<string, MediaRouteExecutionStatus>>, sinkErrors: Readonly<Record<string, string>>) => void;
  readonly onMeter?: (event: MediaMeterTelemetryEvent) => void;
}): Promise<ActiveExecutedRouteHandle> {
  const precompiledGraph = buildCompiledRouteGraph(input);
  const nativePipeline = await NativeRouteDspPipeline.tryStartForGraph(precompiledGraph);
  const sinkBindings = new Map<string, PooledRouteSinkBinding>();
  const initialSinkStatuses: Record<string, MediaRouteExecutionStatus> = {};
  const initialSinkErrors: Record<string, string> = {};

  for (const device of input.targets) {
    initialSinkStatuses[device.id] = 'connecting';
    try {
      const member = input.savedGroup?.members.find((m) => m.physicalDeviceId === device.id);
      const channels = Math.max(1, member?.assignedRoles.length ?? 2);
      const binding = await input.senderPool.acquireSinkForRoute({
        routeId: input.routeId,
        device,
        sourceLabel: input.sourceLabel,
        sampleRate: 48000,
        channels,
        softwareVolumeUpstream: Boolean(nativePipeline),
        onStateChange: (st) => {
          initialSinkStatuses[device.id] = st.status;
          if (st.lastError) initialSinkErrors[device.id] = st.lastError;
        },
      });
      sinkBindings.set(device.id, binding);
      initialSinkStatuses[device.id] = binding.state().status;
    } catch (err) {
      initialSinkStatuses[device.id] = 'failed';
      initialSinkErrors[device.id] = err instanceof Error ? err.message : 'sender_connect_failed';
    }
  }

  const handle = startMediaRouteExecution({
    ...input,
    precompiledGraph,
    nativePipeline,
    sinkBindings,
    initialSinkStatuses,
    initialSinkErrors,
  });
  await handle.setVolumePct(handle.volumePct, false);
  return handle;
}
