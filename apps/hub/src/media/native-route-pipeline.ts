/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  ChannelMatrixCell,
  DspNodeConfig,
  MediaGraph,
  MediaGraphNode,
} from '@haus/core/media';
import {
  NativeDspPipeProcessor,
  type NativeDspPipeTelemetry,
  resolveNativeAudioBinaryPath,
} from '@haus/media';

export interface SinkNativeDspWorker {
  readonly deviceId: string;
  readonly sinkNode: MediaGraphNode;
  readonly processor: NativeDspPipeProcessor;
  readonly inChannels: number;
  readonly outChannels: number;
  readonly muted: boolean;
}

function collectUpstreamChain(graph: MediaGraph, sinkId: string): MediaGraphNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, string[]>();
  for (const e of graph.edges) {
    incoming.set(e.toNodeId, [...(incoming.get(e.toNodeId) ?? []), e.fromNodeId]);
  }
  const chain: MediaGraphNode[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = sinkId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const node = byId.get(cursor);
    if (node) chain.unshift(node);
    cursor = incoming.get(cursor)?.[0];
  }
  return chain;
}

function mergeDspConfigs(nodes: readonly MediaGraphNode[]): DspNodeConfig | undefined {
  const dspNodes = nodes.map((n) => n.dsp).filter((d): d is DspNodeConfig => Boolean(d));
  if (dspNodes.length === 0) return undefined;
  let gainDb = 0;
  let balance = 0;
  let delayMs = 0;
  let phaseInvert = false;
  let bitPerfectBypass = false;
  let limiterCeilingDb = -0.3;
  const eqBands: DspNodeConfig['eqBands'][number][] = [];
  for (const d of dspNodes) {
    gainDb += d.gainDb;
    balance = d.balance !== 0 ? d.balance : balance;
    delayMs += d.delayMs;
    if (d.phaseInvert) phaseInvert = !phaseInvert;
    if (d.bitPerfectBypass) bitPerfectBypass = true;
    if (d.limiterCeilingDb !== undefined) {
      limiterCeilingDb = Math.min(limiterCeilingDb, d.limiterCeilingDb);
    }
    for (const band of d.eqBands) {
      if (eqBands.length < 8) eqBands.push(band);
    }
  }
  return {
    gainDb,
    balance,
    delayMs,
    phaseInvert,
    bitPerfectBypass,
    limiterCeilingDb,
    eqBands,
  };
}

/**
 * Manages per-destination native C++ `NativeDspPipeProcessor` workers (`haus-media-output --dsp-pipe`)
 * for a live production Hub media route so channel mapping, spatial matrices, biquad EQ,
 * calibration delay, clock-drift resampling, gain, and brickwall limiting execute in native C++
 * before transmitting processed PCM to `MediaSenderSessionPool`.
 */
export class NativeRouteDspPipeline {
  private readonly workers = new Map<string, SinkNativeDspWorker>();
  private closed = false;

  private constructor(
    readonly binaryPath: string,
    workers: readonly SinkNativeDspWorker[],
  ) {
    for (const w of workers) this.workers.set(w.deviceId, w);
  }

  static async tryStartForGraph(
    graph: MediaGraph,
    explicitBinaryPath?: string,
  ): Promise<NativeRouteDspPipeline | undefined> {
    const bin = resolveNativeAudioBinaryPath(explicitBinaryPath);
    if (!bin) return undefined;

    const sourceNode = graph.nodes.find((n) => n.kind === 'source');
    const sourceCh = Math.max(1, Math.min(12, sourceNode?.format.channels ?? 2));
    const sampleRate = sourceNode?.format.sampleRate ?? 48000;
    const sinks = graph.nodes.filter((n) => n.kind === 'sink' && n.physicalDeviceId);
    if (sinks.length === 0) return undefined;

    const started: SinkNativeDspWorker[] = [];
    try {
      for (const sink of sinks) {
        const chain = collectUpstreamChain(graph, sink.id);
        const outCh = Math.max(1, Math.min(12, sink.format.channels));
        const hasConvolution = chain.some((n) => Boolean(n.dsp?.convolutionImpulseId));
        if (hasConvolution) {
          // Preserve exact TS convolution IR fallback when an IR impulse is attached
          for (const w of started) await w.processor.close().catch(() => undefined);
          return undefined;
        }
        const processor = await NativeDspPipeProcessor.start({
          binaryPath: bin,
          sampleRate,
          inChannels: sourceCh,
          outChannels: outCh,
        });

        const matrixNode = chain.find((n) => n.kind === 'channel-mapper' && n.channelMatrix);
        if (matrixNode?.channelMatrix) {
          processor.applyChannelMatrix(sourceCh, outCh, matrixNode.channelMatrix, true);
        } else if (sourceCh !== outCh) {
          const fallbackCells: ChannelMatrixCell[] = [];
          for (let o = 0; o < outCh; o++) {
            fallbackCells.push({
              inputChannel: o % sourceCh,
              outputChannel: o,
              gainLinear: 1,
            });
          }
          processor.applyChannelMatrix(sourceCh, outCh, fallbackCells, true);
        }

        const mergedDsp = mergeDspConfigs(chain);
        if (mergedDsp) {
          processor.applyDspConfig(mergedDsp, true);
        }

        const muted = chain.some((n) => Boolean(n.muted));
        // No PCM leaves a new worker until the route establishes its gain authority.
        processor.setVolume(0, true);

        started.push({
          deviceId: sink.physicalDeviceId!,
          sinkNode: sink,
          processor,
          inChannels: sourceCh,
          outChannels: outCh,
          muted,
        });
      }
      return new NativeRouteDspPipeline(bin, started);
    } catch {
      for (const w of started) await w.processor.close().catch(() => undefined);
      return undefined;
    }
  }

  listWorkers(): readonly SinkNativeDspWorker[] {
    return [...this.workers.values()];
  }

  updateSinkVolume(deviceId: string, linear0to1: number, instant = false): void {
    if (this.closed) return;
    this.workers.get(deviceId)?.processor.setVolume(linear0to1, instant);
  }

  updateSinkDelayMs(deviceId: string, delayMs: number, instant = false): void {
    if (this.closed) return;
    this.workers.get(deviceId)?.processor.setDelayMs(delayMs, instant);
  }

  updateSinkDriftPpm(deviceId: string, driftPpm: number): void {
    if (this.closed) return;
    this.workers.get(deviceId)?.processor.setDriftPpm(driftPpm);
  }

  updateSinkDsp(deviceId: string, cfg: DspNodeConfig, instant = false): void {
    if (this.closed) return;
    this.workers.get(deviceId)?.processor.applyDspConfig(cfg, instant);
  }

  updateSinkMatrix(deviceId: string, cells: readonly ChannelMatrixCell[]): void {
    if (this.closed) return;
    const w = this.workers.get(deviceId);
    if (!w) return;
    w.processor.applyChannelMatrix(w.inChannels, w.outChannels, cells, true);
  }

  /**
   * Dynamically joins a new destination sink into an active native C++ pipeline
   * without restarting or glitching already-playing sink workers.
   */
  async addSinkWorker(options: {
    readonly sinkNode: MediaGraphNode;
    readonly sourceChannels: number;
    readonly sampleRate: number;
    readonly initialDelayMs?: number;
    readonly dspConfig?: DspNodeConfig;
    readonly channelMatrix?: readonly ChannelMatrixCell[];
    readonly muted?: boolean;
  }): Promise<SinkNativeDspWorker | undefined> {
    if (this.closed || !options.sinkNode.physicalDeviceId) return undefined;
    const deviceId = options.sinkNode.physicalDeviceId;
    if (this.workers.has(deviceId)) return this.workers.get(deviceId);
    const inChannels = Math.max(1, Math.min(12, Math.round(options.sourceChannels)));
    const outChannels = Math.max(1, Math.min(12, Math.round(options.sinkNode.format.channels)));
    const processor = await NativeDspPipeProcessor.start({
      binaryPath: this.binaryPath,
      sampleRate: options.sampleRate,
      inChannels,
      outChannels,
    });
    if (options.channelMatrix && options.channelMatrix.length > 0) {
      processor.applyChannelMatrix(inChannels, outChannels, options.channelMatrix, true);
    } else if (inChannels !== outChannels) {
      const cells: ChannelMatrixCell[] = [];
      for (let o = 0; o < outChannels; o++) {
        cells.push({ inputChannel: o % inChannels, outputChannel: o, gainLinear: 1 });
      }
      processor.applyChannelMatrix(inChannels, outChannels, cells, true);
    }
    if (options.dspConfig) {
      processor.applyDspConfig(options.dspConfig, true);
    }
    if (options.initialDelayMs !== undefined) {
      processor.setDelayMs(options.initialDelayMs, true);
    }
    const muted = Boolean(options.muted);
    const protocol = options.sinkNode.protocol ?? 'haus-native';
    const initialGain = muted ? 0 : protocol === 'physical' || protocol === 'bluetooth' ? 0 : 1;
    processor.setVolume(initialGain, true);
    const worker: SinkNativeDspWorker = {
      deviceId,
      sinkNode: options.sinkNode,
      processor,
      inChannels,
      outChannels,
      muted,
    };
    this.workers.set(deviceId, worker);
    return worker;
  }

  /**
   * Cleanly removes a destination sink worker from an active route without affecting
   * remaining destinations.
   */
  async removeSinkWorker(deviceId: string): Promise<boolean> {
    const existing = this.workers.get(deviceId);
    if (!existing) return false;
    this.workers.delete(deviceId);
    await existing.processor.close().catch(() => undefined);
    return true;
  }

  async processAllSinks(
    sourceInterleaved: Float32Array,
    ptsUs: number,
  ): Promise<
    Array<{
      readonly worker: SinkNativeDspWorker;
      readonly samples: Float32Array;
      readonly frames: number;
    }>
  > {
    if (this.closed) return [];
    const ptsSec = Math.max(0, ptsUs / 1_000_000);
    return Promise.all(
      [...this.workers.values()].map(async (worker) => {
        const samples = await worker.processor.processBlock(sourceInterleaved, ptsSec);
        const frames = Math.floor(samples.length / Math.max(1, worker.outChannels));
        return { worker, samples, frames };
      }),
    );
  }

  telemetry(): Readonly<Record<string, NativeDspPipeTelemetry>> {
    const out: Record<string, NativeDspPipeTelemetry> = {};
    for (const [id, w] of this.workers) out[id] = w.processor.telemetry();
    return out;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.all(
      [...this.workers.values()].map((w) => w.processor.close().catch(() => undefined)),
    );
    this.workers.clear();
  }
}
