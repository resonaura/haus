/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  ChannelLayoutId,
  MediaCodecId,
  MediaProtocolId,
  SampleFormatId,
  SpeakerRole,
} from './types.js';

export type MediaGraphNodeKind =
  | 'source'
  | 'sink'
  | 'mixer'
  | 'splitter'
  | 'channel-mapper'
  | 'resampler'
  | 'dsp'
  | 'encoder'
  | 'decoder';

export interface MediaAudioFormat {
  readonly codec: MediaCodecId;
  readonly sampleFormat: SampleFormatId;
  readonly sampleRate: number;
  readonly channels: number;
  readonly layout: ChannelLayoutId;
  readonly roles?: readonly SpeakerRole[];
}

export interface DspBiquadBand {
  readonly id: string;
  readonly enabled: boolean;
  readonly type:
    'peaking' | 'lowpass' | 'highpass' | 'lowshelf' | 'highshelf' | 'notch' | 'allpass';
  readonly frequencyHz: number;
  readonly q: number;
  readonly gainDb: number;
}

export interface DspCrossoverSpec {
  readonly enabled: boolean;
  readonly frequencyHz: number;
  readonly slopeDbPerOct: 12 | 24;
  readonly routeSubwooferRole?: SpeakerRole;
}

export interface DspNodeConfig {
  readonly profileName?: string;
  readonly bitPerfectBypass?: boolean;
  readonly gainDb: number;
  readonly balance: number;
  readonly delayMs: number;
  readonly phaseInvert?: boolean;
  readonly loudnessNormalizeTargetLufs?: number;
  readonly limiterCeilingDb?: number;
  readonly crossover?: DspCrossoverSpec;
  readonly eqBands: readonly DspBiquadBand[];
  readonly convolutionImpulseId?: string;
}

export interface ChannelMatrixCell {
  readonly inputChannel: number;
  readonly outputChannel: number;
  readonly gainLinear: number;
  readonly invertPolarity?: boolean;
}

export interface MediaGraphNode {
  readonly id: string;
  readonly kind: MediaGraphNodeKind;
  readonly label: string;
  readonly executionNodeId: string;
  readonly physicalDeviceId?: string;
  readonly endpointId?: string;
  readonly protocol?: MediaProtocolId;
  readonly format: MediaAudioFormat;
  readonly muted?: boolean;
  readonly dsp?: DspNodeConfig;
  readonly channelMatrix?: readonly ChannelMatrixCell[];
  readonly capturesAcousticRoomId?: string;
  readonly emitsAcousticRoomId?: string;
}

export interface MediaGraphEdge {
  readonly id: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly transport: 'in-process' | 'shm-ring' | 'haus-native' | 'protocol-wire' | 'webrtc-relay';
  readonly encrypted?: boolean;
  readonly maxLatencyMs?: number;
}

export interface MediaGraph {
  readonly id: string;
  readonly sessionId: string;
  readonly revision: number;
  readonly nodes: readonly MediaGraphNode[];
  readonly edges: readonly MediaGraphEdge[];
}

export interface MediaGraphValidationResult {
  readonly valid: boolean;
  readonly topologicalOrder: readonly string[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Validates DAG acyclicity, endpoint references, and acoustic/loopback feedback loops
 * (e.g., preventing Haus Audio virtual capture from routing back into the same machine's Haus Audio sink,
 * or an open un-echo-cancelled room microphone feeding a speaker in the same room).
 */
export function validateMediaGraph(
  graph: MediaGraph,
  options?: { readonly aecEnabledNodeIds?: ReadonlySet<string> },
): MediaGraphValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const nodeMap = new Map<string, MediaGraphNode>();

  for (const node of graph.nodes) {
    if (nodeMap.has(node.id)) {
      errors.push(`duplicate_graph_node:${node.id}`);
    }
    nodeMap.set(node.id, node);
  }

  const adj = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const id of nodeMap.keys()) {
    adj.set(id, []);
    indegree.set(id, 0);
  }

  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.fromNodeId)) {
      errors.push(`missing_edge_source:${edge.fromNodeId}`);
      continue;
    }
    if (!nodeMap.has(edge.toNodeId)) {
      errors.push(`missing_edge_target:${edge.toNodeId}`);
      continue;
    }
    if (edge.fromNodeId === edge.toNodeId) {
      errors.push(`self_loop:${edge.fromNodeId}`);
      continue;
    }
    adj.get(edge.fromNodeId)!.push(edge.toNodeId);
    indegree.set(edge.toNodeId, (indegree.get(edge.toNodeId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of indegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    for (const next of adj.get(current) ?? []) {
      const updated = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, updated);
      if (updated === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length !== nodeMap.size) {
    errors.push('cycle_detected_in_media_graph');
  }

  // Check reachability from sources to sinks for feedback hazards.
  const sources = graph.nodes.filter((n) => n.kind === 'source');
  for (const source of sources) {
    const visited = new Set<string>();
    const stack = [source.id];
    while (stack.length > 0) {
      const curId = stack.pop()!;
      if (visited.has(curId)) continue;
      visited.add(curId);
      const curNode = nodeMap.get(curId);
      if (curNode && curNode.kind === 'sink') {
        if (
          source.physicalDeviceId &&
          curNode.physicalDeviceId &&
          source.physicalDeviceId === curNode.physicalDeviceId &&
          source.endpointId &&
          source.endpointId === curNode.endpointId
        ) {
          errors.push(`loopback_feedback_hazard:${source.physicalDeviceId}`);
        } else if (
          source.capturesAcousticRoomId &&
          curNode.emitsAcousticRoomId &&
          source.capturesAcousticRoomId === curNode.emitsAcousticRoomId &&
          !options?.aecEnabledNodeIds?.has(source.id)
        ) {
          errors.push(`acoustic_feedback_hazard_room:${source.capturesAcousticRoomId}`);
        }
      }
      for (const next of adj.get(curId) ?? []) {
        stack.push(next);
      }
    }
  }

  return {
    valid: errors.length === 0,
    topologicalOrder,
    errors,
    warnings,
  };
}

export interface BitPerfectEvaluation {
  readonly bitPerfect: boolean;
  readonly lossless: boolean;
  readonly reasons: readonly string[];
}

const LOSSLESS_CODECS = new Set<MediaCodecId>([
  'pcm-f32le',
  'pcm-s24le',
  'pcm-s16le',
  'flac',
  'alac',
]);

/**
 * Verifies whether a source-to-sink path preserves bit-exact integer/PCM samples end-to-end.
 * Never claims bit-perfect or lossless status if resampling, lossy codecs, mixing, EQ, or gain alters samples.
 */
export function evaluateBitPerfectPath(pathNodes: readonly MediaGraphNode[]): BitPerfectEvaluation {
  if (pathNodes.length < 2) {
    return { bitPerfect: false, lossless: false, reasons: ['incomplete_path'] };
  }
  const reasons: string[] = [];
  let lossless = true;
  const firstRate = pathNodes[0]!.format.sampleRate;
  const firstChannels = pathNodes[0]!.format.channels;

  for (const node of pathNodes) {
    if (!LOSSLESS_CODECS.has(node.format.codec)) {
      lossless = false;
      reasons.push(`lossy_codec:${node.format.codec}`);
    }
    if (node.format.sampleRate !== firstRate || node.kind === 'resampler') {
      reasons.push(`sample_rate_conversion:${firstRate}->${node.format.sampleRate}`);
    }
    if (node.kind === 'mixer') {
      reasons.push('multi_source_mixing');
    }
    if (node.kind === 'channel-mapper' && node.format.channels !== firstChannels) {
      reasons.push(`channel_remapping:${firstChannels}->${node.format.channels}`);
    }
    if (node.dsp && !node.dsp.bitPerfectBypass) {
      if (Math.abs(node.dsp.gainDb) > 1e-6) reasons.push('digital_gain_applied');
      if (Math.abs(node.dsp.balance) > 1e-6) reasons.push('balance_applied');
      if (node.dsp.phaseInvert) reasons.push('polarity_inverted');
      if (node.dsp.loudnessNormalizeTargetLufs !== undefined) reasons.push('loudness_normalized');
      if (node.dsp.limiterCeilingDb !== undefined) reasons.push('limiter_active');
      if (node.dsp.crossover?.enabled) reasons.push('crossover_active');
      if (node.dsp.convolutionImpulseId) reasons.push('convolution_active');
      if (node.dsp.eqBands.some((b) => b.enabled && Math.abs(b.gainDb) > 1e-6)) {
        reasons.push('parametric_eq_active');
      }
    }
  }

  return {
    bitPerfect: lossless && reasons.length === 0,
    lossless,
    reasons,
  };
}
