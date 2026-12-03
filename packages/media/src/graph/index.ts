/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { validateMediaGraph, type MediaGraph, type MediaGraphNode } from '@haus/core/media';
import { AdaptiveHermiteResampler, applyChannelMatrix, DspProcessorChain } from '../dsp/index.js';

export * from './native-engine.js';
export * from './native-pipe.js';

export interface SinkFrameConsumer {
  (node: MediaGraphNode, samples: Float32Array, frames: number, ptsUs: number): void;
}

export interface MediaGraphTelemetry {
  readonly processedBlocks: number;
  readonly lastProcessTimeMs: number;
  readonly peakByNodeId: Readonly<Record<string, number>>;
}

/**
 * In-process deterministic execution engine for `MediaGraph` topologies:
 * executes validated topological order across sources, mixers, channel-mappers,
 * resamplers, DSP chains, and sink callbacks without mutating caller input buffers.
 */
export class MediaGraphEngine {
  private graph: MediaGraph;
  private topologicalOrder: readonly string[];
  private readonly dspByNodeId = new Map<string, DspProcessorChain>();
  private readonly resamplerByEdgeKey = new Map<string, AdaptiveHermiteResampler>();
  private readonly peakByNodeId = new Map<string, number>();
  private processedBlocks = 0;
  private lastProcessTimeMs = 0;

  constructor(
    graph: MediaGraph,
    options?: {
      readonly aecEnabledNodeIds?: ReadonlySet<string>;
      readonly impulseLibrary?: ReadonlyMap<string, Float32Array>;
    },
  ) {
    const validation = validateMediaGraph(graph, {
      aecEnabledNodeIds: options?.aecEnabledNodeIds,
    });
    if (!validation.valid) {
      throw new Error(`Invalid media graph: ${validation.errors.join(', ')}`);
    }
    this.graph = graph;
    this.topologicalOrder = validation.topologicalOrder;
    this.initializeProcessors(options?.impulseLibrary);
  }

  private initializeProcessors(impulseLibrary?: ReadonlyMap<string, Float32Array>): void {
    const nodeById = new Map(this.graph.nodes.map((n) => [n.id, n]));
    for (const node of this.graph.nodes) {
      if (node.dsp) {
        const existing = this.dspByNodeId.get(node.id);
        if (existing) {
          existing.updateConfig(node.dsp, impulseLibrary);
        } else {
          this.dspByNodeId.set(
            node.id,
            new DspProcessorChain(
              node.format.channels,
              node.format.sampleRate,
              node.dsp,
              impulseLibrary,
            ),
          );
        }
      }
    }

    for (const edge of this.graph.edges) {
      const from = nodeById.get(edge.fromNodeId);
      const to = nodeById.get(edge.toNodeId);
      if (from && to && to.kind === 'resampler') {
        const key = `${edge.fromNodeId}->${edge.toNodeId}`;
        if (!this.resamplerByEdgeKey.has(key)) {
          this.resamplerByEdgeKey.set(
            key,
            new AdaptiveHermiteResampler(
              to.format.channels,
              from.format.sampleRate,
              to.format.sampleRate,
            ),
          );
        }
      }
    }
  }

  updateGraph(
    nextGraph: MediaGraph,
    options?: {
      readonly aecEnabledNodeIds?: ReadonlySet<string>;
      readonly impulseLibrary?: ReadonlyMap<string, Float32Array>;
    },
  ): void {
    const validation = validateMediaGraph(nextGraph, {
      aecEnabledNodeIds: options?.aecEnabledNodeIds,
    });
    if (!validation.valid) {
      throw new Error(`Invalid media graph update: ${validation.errors.join(', ')}`);
    }
    this.graph = nextGraph;
    this.topologicalOrder = validation.topologicalOrder;
    this.initializeProcessors(options?.impulseLibrary);
  }

  /**
   * Executes one audio quantum across the entire graph.
   */
  processQuantum(
    sourceBuffers: ReadonlyMap<string, Float32Array>,
    ptsUs: number,
    onSinkFrame: SinkFrameConsumer,
  ): void {
    const t0 = performance.now();
    const nodeById = new Map(this.graph.nodes.map((n) => [n.id, n]));
    const incomingByTarget = new Map<string, string[]>();
    for (const edge of this.graph.edges) {
      incomingByTarget.set(edge.toNodeId, [
        ...(incomingByTarget.get(edge.toNodeId) ?? []),
        edge.fromNodeId,
      ]);
    }

    const outputs = new Map<string, { buffer: Float32Array; frames: number }>();

    for (const nodeId of this.topologicalOrder) {
      const node = nodeById.get(nodeId);
      if (!node) continue;

      if (node.kind === 'source') {
        const src = sourceBuffers.get(node.id);
        if (!src) continue;
        const copy = new Float32Array(src);
        if (node.muted) copy.fill(0);
        if (node.dsp) this.dspByNodeId.get(node.id)?.processInterleaved(copy);
        const frames = Math.floor(copy.length / Math.max(1, node.format.channels));
        outputs.set(node.id, { buffer: copy, frames });
        this.recordPeak(node.id, copy);
        continue;
      }

      const upstreamIds = incomingByTarget.get(node.id) ?? [];
      const upstream = upstreamIds
        .map((id) => ({ id, node: nodeById.get(id), out: outputs.get(id) }))
        .filter(
          (
            u,
          ): u is {
            id: string;
            node: MediaGraphNode;
            out: { buffer: Float32Array; frames: number };
          } => Boolean(u.node && u.out),
        );
      if (upstream.length === 0) continue;

      const lead = upstream[0]!;
      let currentBuf: Float32Array;
      let currentFrames = lead.out.frames;

      if (node.kind === 'mixer') {
        const ch = node.format.channels;
        currentFrames = Math.max(...upstream.map((u) => u.out.frames));
        currentBuf = new Float32Array(currentFrames * ch);
        for (const u of upstream) {
          const uCh = u.node.format.channels;
          const copyFrames = Math.min(currentFrames, u.out.frames);
          for (let f = 0; f < copyFrames; f++) {
            for (let c = 0; c < ch; c++) {
              const s = u.out.buffer[f * uCh + (c % uCh)]!;
              currentBuf[f * ch + c] = currentBuf[f * ch + c]! + s;
            }
          }
        }
      } else if (node.kind === 'channel-mapper' && node.channelMatrix) {
        currentBuf = new Float32Array(currentFrames * node.format.channels);
        applyChannelMatrix(
          lead.out.buffer,
          lead.node.format.channels,
          currentBuf,
          node.format.channels,
          node.channelMatrix,
        );
      } else if (node.kind === 'resampler') {
        const key = `${lead.id}->${node.id}`;
        const resampler = this.resamplerByEdgeKey.get(key);
        const estFrames =
          Math.ceil(
            (lead.out.frames * node.format.sampleRate) / Math.max(1, lead.node.format.sampleRate),
          ) + 8;
        const scratch = new Float32Array(estFrames * node.format.channels);
        if (resampler) {
          const res = resampler.process(lead.out.buffer, scratch);
          currentFrames = res.outputFramesWritten;
          currentBuf = scratch.subarray(0, currentFrames * node.format.channels);
        } else {
          currentBuf = new Float32Array(lead.out.buffer);
        }
      } else {
        currentBuf = new Float32Array(lead.out.buffer);
      }

      if (node.muted) {
        currentBuf.fill(0);
      } else if (node.dsp) {
        this.dspByNodeId.get(node.id)?.processInterleaved(currentBuf);
      }

      outputs.set(node.id, { buffer: currentBuf, frames: currentFrames });
      this.recordPeak(node.id, currentBuf);

      if (node.kind === 'sink') {
        onSinkFrame(node, currentBuf, currentFrames, ptsUs);
      }
    }

    this.processedBlocks++;
    this.lastProcessTimeMs = performance.now() - t0;
  }

  private recordPeak(nodeId: string, buffer: Float32Array): void {
    let peak = 0;
    for (let i = 0; i < buffer.length; i++) {
      const abs = Math.abs(buffer[i]!);
      if (abs > peak) peak = abs;
    }
    this.peakByNodeId.set(nodeId, peak);
  }

  telemetry(): MediaGraphTelemetry {
    return {
      processedBlocks: this.processedBlocks,
      lastProcessTimeMs: this.lastProcessTimeMs,
      peakByNodeId: Object.fromEntries(this.peakByNodeId),
    };
  }
}
