/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { MEDIA_PROTOCOL_CAPABILITIES, selectOptimalEndpointProtocol } from './capabilities.js';
import { resolveDeviceChannelCapability, type DeviceAudioProfile } from './device-profiles.js';
import type {
  ChannelMatrixCell,
  MediaAudioFormat,
  MediaGraph,
  MediaGraphEdge,
  MediaGraphNode,
} from './graph.js';
import {
  CHANNEL_LAYOUT_ROLES,
  type ChannelLayoutId,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type SpeakerRole,
} from './types.js';

export type MediaGroupMode = 'duplicate' | 'stereo-pair' | 'surround' | 'custom-matrix';

export interface MediaGroupMember {
  readonly physicalDeviceId: string;
  readonly endpointId?: string;
  readonly protocolOverride?: MediaProtocolId;
  readonly assignedRoles: readonly SpeakerRole[];
  readonly volumeTrimDb: number;
  readonly delayOffsetMs: number;
  readonly muted: boolean;
  readonly crossoverHz?: number;
}

export interface SavedMediaGroup {
  readonly id: string;
  readonly name: string;
  readonly roomId?: string;
  readonly icon?: string;
  readonly mode: MediaGroupMode;
  readonly layout: ChannelLayoutId;
  readonly masterVolumePct: number;
  readonly balance: number;
  readonly exposeVirtualOsDevice?: boolean;
  readonly virtualDeviceName?: string;
  readonly members: readonly MediaGroupMember[];
  readonly customMatrix?: readonly ChannelMatrixCell[];
  readonly updatedAt: number;
}

export interface GroupVolumeDistribution {
  readonly physicalDeviceId: string;
  readonly effectiveVolumePct: number;
  readonly muted: boolean;
}

/**
 * Computes individual endpoint volumes from a group master slider (0..100%),
 * stereo balance (-1..+1), and per-speaker dB trim while honoring individual mutes.
 */
export function computeGroupMemberVolumes(
  group: SavedMediaGroup,
): readonly GroupVolumeDistribution[] {
  const masterLinear = Math.max(0, Math.min(100, group.masterVolumePct)) / 100;
  const bal = Math.max(-1, Math.min(1, group.balance));

  return group.members.map((member) => {
    if (member.muted || masterLinear === 0) {
      return { physicalDeviceId: member.physicalDeviceId, effectiveVolumePct: 0, muted: true };
    }
    const trimLinear = Math.pow(10, Math.max(-24, Math.min(12, member.volumeTrimDb)) / 20);
    let balanceGain = 1;
    const hasLeft = member.assignedRoles.some(
      (r) => r === 'FL' || r === 'SL' || r === 'BL' || r === 'TFL' || r === 'TRL',
    );
    const hasRight = member.assignedRoles.some(
      (r) => r === 'FR' || r === 'SR' || r === 'BR' || r === 'TFR' || r === 'TRR',
    );
    if (hasLeft && !hasRight && bal > 0) {
      balanceGain = 1 - bal;
    } else if (hasRight && !hasLeft && bal < 0) {
      balanceGain = 1 + bal;
    }
    const pct = Math.round(
      Math.max(0, Math.min(100, masterLinear * trimLinear * balanceGain * 100)),
    );
    return {
      physicalDeviceId: member.physicalDeviceId,
      effectiveVolumePct: pct,
      muted: false,
    };
  });
}

/**
 * ITU-R BS.775 / standard extraction matrix mapping an input layout's channels onto a member's assigned roles.
 * If an endpoint only accepts 2-channel stereo (e.g., AirPlay 1 or Bluetooth speaker acting as Center or Surround),
 * the assigned role(s) are extracted cleanly into its supported transport channels without special-case hacks.
 */
export function buildRoleExtractionMatrix(
  sourceRoles: readonly SpeakerRole[],
  targetRoles: readonly SpeakerRole[],
  endpointMaxChannels: number,
): readonly ChannelMatrixCell[] {
  const cells: ChannelMatrixCell[] = [];
  const outChannels = Math.max(1, Math.min(endpointMaxChannels, Math.max(targetRoles.length, 2)));

  const indexOfRole = (role: SpeakerRole) => sourceRoles.indexOf(role);

  if (targetRoles.length === 1) {
    const role = targetRoles[0]!;
    const srcIdx = indexOfRole(role);
    if (srcIdx >= 0) {
      for (let out = 0; out < Math.min(2, outChannels); out++) {
        cells.push({ inputChannel: srcIdx, outputChannel: out, gainLinear: 1.0 });
      }
      return cells;
    }
    // Mono or LFE derived from FL + FR (-3 dB sum) when source is stereo.
    if (role === 'MONO' || role === 'LFE' || role === 'FC') {
      const fl = indexOfRole('FL');
      const fr = indexOfRole('FR');
      if (fl >= 0 && fr >= 0) {
        cells.push({ inputChannel: fl, outputChannel: 0, gainLinear: 0.7071 });
        cells.push({ inputChannel: fr, outputChannel: 0, gainLinear: 0.7071 });
        if (outChannels >= 2) {
          cells.push({ inputChannel: fl, outputChannel: 1, gainLinear: 0.7071 });
          cells.push({ inputChannel: fr, outputChannel: 1, gainLinear: 0.7071 });
        }
      } else if (sourceRoles.length > 0) {
        cells.push({ inputChannel: 0, outputChannel: 0, gainLinear: 1.0 });
      }
      return cells;
    }
  }

  targetRoles.forEach((role, idx) => {
    const outCh = idx % outChannels;
    const exact = indexOfRole(role);
    if (exact >= 0) {
      cells.push({ inputChannel: exact, outputChannel: outCh, gainLinear: 1.0 });
    } else if (role === 'FL' && indexOfRole('MONO') >= 0) {
      cells.push({ inputChannel: indexOfRole('MONO'), outputChannel: outCh, gainLinear: 0.7071 });
    } else if (role === 'FR' && indexOfRole('MONO') >= 0) {
      cells.push({ inputChannel: indexOfRole('MONO'), outputChannel: outCh, gainLinear: 0.7071 });
    }
  });

  if (cells.length === 0 && sourceRoles.length > 0) {
    cells.push({ inputChannel: 0, outputChannel: 0, gainLinear: 1.0 });
    if (sourceRoles.length > 1 && outChannels > 1) {
      cells.push({ inputChannel: 1, outputChannel: 1, gainLinear: 1.0 });
    }
  }

  return cells;
}

export interface CompileGroupGraphInput {
  readonly sessionId: string;
  readonly sourceNodeId: string;
  readonly sourceLabel: string;
  readonly sourceExecutionNodeId: string;
  readonly sourcePhysicalDeviceId?: string;
  readonly sourceFormat: MediaAudioFormat;
  readonly group: SavedMediaGroup;
  readonly devicesById: ReadonlyMap<string, PhysicalMediaDevice>;
  readonly endpointCalibrationsMs?: ReadonlyMap<string, number>;
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
}

export interface CompiledGroupGraph {
  readonly graph: MediaGraph;
  readonly targetLatenciesMs: ReadonlyMap<string, number>;
  readonly warnings: readonly string[];
}

/**
 * Compiles any duplicate, stereo-pair, surround (2.1..7.1.4), or custom-matrix group
 * into a concrete `MediaGraph` with automatic delay compensation so earlier speakers wait
 * for the highest-latency protocol endpoint in the group.
 */
export function compileGroupToMediaGraph(input: CompileGroupGraphInput): CompiledGroupGraph {
  const nodes: MediaGraphNode[] = [];
  const edges: MediaGraphEdge[] = [];
  const warnings: string[] = [];

  const sourceRoles: readonly SpeakerRole[] =
    input.sourceFormat.roles ??
    (input.sourceFormat.layout !== 'custom'
      ? CHANNEL_LAYOUT_ROLES[input.sourceFormat.layout]
      : ['FL', 'FR']);

  nodes.push({
    id: input.sourceNodeId,
    kind: 'source',
    label: input.sourceLabel,
    executionNodeId: input.sourceExecutionNodeId,
    physicalDeviceId: input.sourcePhysicalDeviceId,
    format: { ...input.sourceFormat, roles: sourceRoles },
  });

  const resolvedMembers: Array<{
    member: MediaGroupMember;
    device: PhysicalMediaDevice;
    protocol: MediaProtocolId;
    endpointId: string;
    execNodeId: string;
    baseLatencyMs: number;
    maxChannels: number;
    sampleRate: number;
  }> = [];

  for (const member of input.group.members) {
    const device = input.devicesById.get(member.physicalDeviceId);
    if (!device) {
      warnings.push(`missing_group_device:${member.physicalDeviceId}`);
      continue;
    }
    const selection = selectOptimalEndpointProtocol(
      {
        endpoints: device.endpoints,
        protocolOverride: member.protocolOverride ?? device.protocolOverride,
      },
      {
        mode: input.group.mode === 'duplicate' ? 'multiroom' : 'cinema',
        requiredChannels: member.assignedRoles.length,
      },
    );
    if (!selection.endpoint || !selection.protocol) {
      warnings.push(`unreachable_group_device:${device.name}`);
      continue;
    }
    const caps = MEDIA_PROTOCOL_CAPABILITIES[selection.protocol];
    const calKey = `${device.id}::${selection.endpoint.endpointId}`;
    const measuredLatency = input.endpointCalibrationsMs?.get(calKey) ?? caps.typicalLatencyMs;
    const execNodeId =
      selection.endpoint.discoveringHubIds[0] ?? device.hubId ?? input.sourceExecutionNodeId;
    const preferredRate = caps.sampleRates.includes(input.sourceFormat.sampleRate)
      ? input.sourceFormat.sampleRate
      : caps.sampleRates.includes(48000)
        ? 48000
        : (caps.sampleRates[0] ?? 44100);

    const profile = input.deviceProfiles?.[device.id];
    const resolvedCap = resolveDeviceChannelCapability(device, profile);
    const protocolMaxCh = selection.endpoint.maxChannels ?? caps.maxChannels;
    const effectiveMaxCh =
      resolvedCap.effectiveMode === 'mono' && selection.protocol === 'physical'
        ? 1
        : Math.min(
            protocolMaxCh,
            Math.max(resolvedCap.effectiveChannels, selection.protocol === 'physical' ? 1 : 2),
          );

    resolvedMembers.push({
      member,
      device,
      protocol: selection.protocol,
      endpointId: selection.endpoint.endpointId,
      execNodeId,
      baseLatencyMs: measuredLatency,
      maxChannels: effectiveMaxCh,
      sampleRate: preferredRate,
    });
  }

  const maxEndpointLatency = resolvedMembers.reduce(
    (max, item) => Math.max(max, item.baseLatencyMs),
    0,
  );
  const targetLatenciesMs = new Map<string, number>();

  for (const item of resolvedMembers) {
    const profile = input.deviceProfiles?.[item.device.id];
    const resolvedCap = resolveDeviceChannelCapability(item.device, profile);
    const roles: readonly SpeakerRole[] =
      input.group.mode === 'duplicate'
        ? resolvedCap.effectiveMode === 'mono'
          ? ['MONO']
          : ['FL', 'FR']
        : item.member.assignedRoles.length > 0
          ? item.member.assignedRoles
          : resolvedCap.effectiveMode === 'mono'
            ? ['MONO']
            : ['FL', 'FR'];

    const matrix =
      input.group.mode === 'custom-matrix' && input.group.customMatrix
        ? input.group.customMatrix
        : buildRoleExtractionMatrix(sourceRoles, roles, item.maxChannels);

    const mapperId = `map:${item.device.id}`;
    const outChannels = Math.min(
      item.maxChannels,
      Math.max(roles.length, roles.length === 1 ? 2 : roles.length),
    );
    const mapperFormat: MediaAudioFormat = {
      codec: 'pcm-f32le',
      sampleFormat: 'f32le',
      sampleRate: input.sourceFormat.sampleRate,
      channels: outChannels,
      layout: outChannels === 1 ? 'mono' : outChannels === 2 ? '2.0' : 'custom',
      roles,
    };

    nodes.push({
      id: mapperId,
      kind: 'channel-mapper',
      label: `${item.device.name} Channel Map`,
      executionNodeId: input.sourceExecutionNodeId,
      format: mapperFormat,
      channelMatrix: matrix,
    });
    edges.push({
      id: `edge:${input.sourceNodeId}->${mapperId}`,
      fromNodeId: input.sourceNodeId,
      toNodeId: mapperId,
      transport: 'in-process',
    });

    let prevNodeId = mapperId;
    if (item.sampleRate !== input.sourceFormat.sampleRate) {
      const resamplerId = `resample:${item.device.id}`;
      nodes.push({
        id: resamplerId,
        kind: 'resampler',
        label: `${item.device.name} Resampler (${item.sampleRate} Hz)`,
        executionNodeId: item.execNodeId,
        format: { ...mapperFormat, sampleRate: item.sampleRate },
      });
      edges.push({
        id: `edge:${prevNodeId}->${resamplerId}`,
        fromNodeId: prevNodeId,
        toNodeId: resamplerId,
        transport: item.execNodeId === input.sourceExecutionNodeId ? 'in-process' : 'haus-native',
        encrypted: item.execNodeId !== input.sourceExecutionNodeId,
      });
      prevNodeId = resamplerId;
    }

    const profileDelay = profile?.delayOffsetMs ?? 0;
    const profileTrim = profile?.gainTrimDb ?? 0;
    const compensationDelayMs = Math.max(
      0,
      maxEndpointLatency - item.baseLatencyMs + item.member.delayOffsetMs + profileDelay,
    );
    targetLatenciesMs.set(item.device.id, item.baseLatencyMs + compensationDelayMs);

    const dspId = `dsp:${item.device.id}`;
    const isSub = roles.length === 1 && roles[0] === 'LFE';
    nodes.push({
      id: dspId,
      kind: 'dsp',
      label: `${item.device.name} DSP`,
      executionNodeId: item.execNodeId,
      format: { ...mapperFormat, sampleRate: item.sampleRate },
      dsp: {
        gainDb: item.member.volumeTrimDb + profileTrim,
        balance: input.group.mode === 'duplicate' ? input.group.balance : 0,
        delayMs: compensationDelayMs,
        limiterCeilingDb: -0.5,
        eqBands: [],
        ...(item.member.crossoverHz || isSub
          ? {
              crossover: {
                enabled: true,
                frequencyHz: item.member.crossoverHz ?? 80,
                slopeDbPerOct: 24,
                routeSubwooferRole: isSub ? 'LFE' : undefined,
              },
            }
          : {}),
      },
    });
    edges.push({
      id: `edge:${prevNodeId}->${dspId}`,
      fromNodeId: prevNodeId,
      toNodeId: dspId,
      transport:
        item.execNodeId === input.sourceExecutionNodeId || prevNodeId.startsWith('resample:')
          ? 'in-process'
          : 'haus-native',
      encrypted: item.execNodeId !== input.sourceExecutionNodeId,
    });

    const sinkId = `sink:${item.device.id}`;
    const caps = MEDIA_PROTOCOL_CAPABILITIES[item.protocol];
    nodes.push({
      id: sinkId,
      kind: 'sink',
      label: item.device.name,
      executionNodeId: item.execNodeId,
      physicalDeviceId: item.device.id,
      endpointId: item.endpointId,
      protocol: item.protocol,
      muted: item.member.muted,
      emitsAcousticRoomId: item.device.roomId,
      format: {
        codec: caps.codecs[0] ?? 'pcm-s16le',
        sampleFormat: caps.sampleFormats[0] ?? 's16le',
        sampleRate: item.sampleRate,
        channels: outChannels,
        layout: mapperFormat.layout,
        roles,
      },
    });
    edges.push({
      id: `edge:${dspId}->${sinkId}`,
      fromNodeId: dspId,
      toNodeId: sinkId,
      transport:
        item.protocol === 'physical'
          ? 'shm-ring'
          : item.protocol === 'haus-native'
            ? 'haus-native'
            : 'protocol-wire',
      encrypted: caps.encryption,
    });
  }

  return {
    graph: {
      id: `graph:${input.sessionId}`,
      sessionId: input.sessionId,
      revision: 1,
      nodes,
      edges,
    },
    targetLatenciesMs,
    warnings,
  };
}
