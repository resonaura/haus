/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { MediaProtocolId, PhysicalMediaDevice } from './types.js';

export type MediaRoutingScenario =
  | '1-home-to-home'
  | '2-remote-control-home-route'
  | '3-remote-client-system-audio-to-home'
  | '4-home-source-to-remote-client'
  | '5-remote-client-to-nearby-local'
  | '6-home-source-to-authorized-nearby'
  | '7-remote-client-configures-home-group'
  | '8-multi-hub-synchronized-playback'
  | '9-autonomous-after-controller-disconnect';

export interface MediaClusterNodeCandidate {
  readonly hubId: string;
  readonly name: string;
  readonly online: boolean;
  readonly fenced: boolean;
  readonly cpuCores: number;
  readonly cpuLoadPct: number;
  readonly freeMemoryMb: number;
  readonly hasHardwareTranscoder: boolean;
  readonly hasPhysicalAudioOutput: boolean;
  readonly supportedProtocols: readonly MediaProtocolId[];
  readonly reachableNetworkIds: readonly string[];
  readonly measuredRttMs?: number;
  readonly bandwidthMbps?: number;
}

export interface MediaRouteExecutionRequest {
  readonly controllerIsRemote: boolean;
  readonly sourceKind: 'home-device' | 'client-system-audio' | 'client-media' | 'hub-input';
  readonly sourceNetworkId?: string;
  readonly sourceHubId?: string;
  readonly destinations: readonly PhysicalMediaDevice[];
  readonly needsTranscoding?: boolean;
  readonly controllerDisconnected?: boolean;
}

export interface MediaExecutionPlan {
  readonly scenario: MediaRoutingScenario;
  readonly coordinatorHubId?: string;
  readonly ingressHubId?: string;
  readonly dspHubId?: string;
  readonly egressHubByDeviceId: Readonly<Record<string, string>>;
  readonly mediaStaysInsideHome: boolean;
  readonly usesDirectClientLocalPath: boolean;
  readonly usesEncryptedRelay: boolean;
  readonly survivesControllerDisconnect: boolean;
  readonly rejectedReason?: string;
}

function scoreNode(
  node: MediaClusterNodeCandidate,
  opts: {
    readonly requiredNetworkIds?: readonly string[];
    readonly requiredProtocol?: MediaProtocolId;
    readonly preferTranscoder?: boolean;
    readonly preferHubId?: string;
  },
): number | undefined {
  if (!node.online || node.fenced) return undefined;
  if (opts.requiredProtocol && !node.supportedProtocols.includes(opts.requiredProtocol)) {
    return undefined;
  }
  if (
    opts.requiredNetworkIds &&
    opts.requiredNetworkIds.length > 0 &&
    !opts.requiredNetworkIds.some((net) => node.reachableNetworkIds.includes(net))
  ) {
    return undefined;
  }

  let score = 200;
  if (opts.preferHubId === node.hubId) score += 250;
  if (opts.preferTranscoder && node.hasHardwareTranscoder) score += 80;
  score += Math.min(64, node.cpuCores * 8);
  score -= Math.round(node.cpuLoadPct * 1.2);
  score += Math.min(50, Math.floor(node.freeMemoryMb / 512) * 5);
  if (node.measuredRttMs !== undefined) {
    score -= Math.min(80, Math.round(node.measuredRttMs));
  }
  if (node.bandwidthMbps !== undefined && node.bandwidthMbps < 10) {
    score -= 60;
  }
  return score;
}

/**
 * Selects optimal distributed execution nodes across the Haus cluster for all 9 local & remote
 * media scenarios, keeping media streams local whenever possible and preserving autonomous
 * playback when a controlling client disconnects.
 */
export function selectMediaExecutionPlan(
  request: MediaRouteExecutionRequest,
  clusterNodes: readonly MediaClusterNodeCandidate[],
): MediaExecutionPlan {
  const allNearby =
    request.destinations.length > 0 &&
    request.destinations.every((d) => d.scope === 'client-local');

  // Scenario 5: Remote client streaming directly to a nearby device on its current foreign network.
  if (
    allNearby &&
    (request.sourceKind === 'client-system-audio' || request.sourceKind === 'client-media')
  ) {
    return {
      scenario: '5-remote-client-to-nearby-local',
      egressHubByDeviceId: {},
      mediaStaysInsideHome: false,
      usesDirectClientLocalPath: true,
      usesEncryptedRelay: false,
      survivesControllerDisconnect: false,
    };
  }

  const healthyNodes = clusterNodes.filter((n) => n.online && !n.fenced);
  if (healthyNodes.length === 0) {
    return {
      scenario: '1-home-to-home',
      egressHubByDeviceId: {},
      mediaStaysInsideHome: false,
      usesDirectClientLocalPath: false,
      usesEncryptedRelay: false,
      survivesControllerDisconnect: false,
      rejectedReason: 'no_online_unfenced_cluster_hubs',
    };
  }

  const egressHubByDeviceId: Record<string, string> = {};
  const participatingHubs = new Set<string>();

  for (const dest of request.destinations) {
    if (dest.scope === 'client-local' || dest.scope === 'remote-authorized') {
      continue;
    }
    const leadEndpoint = dest.endpoints.find((ep) => ep.reachable) ?? dest.endpoints[0];
    const candidateRanked = healthyNodes
      .map((node) => ({
        node,
        score: scoreNode(node, {
          requiredNetworkIds: leadEndpoint?.networkIds,
          requiredProtocol: dest.preferredProtocol ?? leadEndpoint?.protocol,
          preferHubId: dest.hubId ?? leadEndpoint?.discoveringHubIds[0],
        }),
      }))
      .filter(
        (item): item is { node: MediaClusterNodeCandidate; score: number } =>
          item.score !== undefined,
      )
      .sort((a, b) => b.score - a.score || a.node.hubId.localeCompare(b.node.hubId));

    const chosen = candidateRanked[0]?.node ?? healthyNodes[0]!;
    egressHubByDeviceId[dest.id] = chosen.hubId;
    participatingHubs.add(chosen.hubId);
  }

  const dspRanked = healthyNodes
    .map((node) => ({
      node,
      score:
        scoreNode(node, {
          preferTranscoder: request.needsTranscoding,
          preferHubId: request.sourceHubId ?? [...participatingHubs][0],
        }) ?? -999,
    }))
    .sort((a, b) => b.score - a.score || a.node.hubId.localeCompare(b.node.hubId));

  const dspHub = dspRanked[0]!.node;
  const ingressHubId = request.sourceHubId ?? dspHub.hubId;

  const hasAuthorizedNearbyDest = request.destinations.some(
    (d) => d.scope === 'client-local' || d.scope === 'remote-authorized',
  );
  const sourceIsHome = request.sourceKind === 'home-device' || request.sourceKind === 'hub-input';

  let scenario: MediaRoutingScenario = '1-home-to-home';
  if (request.controllerDisconnected && sourceIsHome) {
    scenario = '9-autonomous-after-controller-disconnect';
  } else if (sourceIsHome && hasAuthorizedNearbyDest && request.controllerIsRemote) {
    scenario = '6-home-source-to-authorized-nearby';
  } else if (sourceIsHome && request.destinations.length === 0 && request.controllerIsRemote) {
    scenario = '4-home-source-to-remote-client';
  } else if (!sourceIsHome && request.controllerIsRemote) {
    scenario = '3-remote-client-system-audio-to-home';
  } else if (sourceIsHome && request.controllerIsRemote && request.destinations.length > 1) {
    scenario = '7-remote-client-configures-home-group';
  } else if (sourceIsHome && request.controllerIsRemote) {
    scenario = '2-remote-control-home-route';
  } else if (participatingHubs.size > 1) {
    scenario = '8-multi-hub-synchronized-playback';
  }

  const mediaStaysInsideHome =
    sourceIsHome && !hasAuthorizedNearbyDest && request.destinations.length > 0;
  const survivesControllerDisconnect =
    sourceIsHome && !hasAuthorizedNearbyDest && request.destinations.length > 0;

  return {
    scenario,
    coordinatorHubId: dspHub.hubId,
    ingressHubId,
    dspHubId: dspHub.hubId,
    egressHubByDeviceId,
    mediaStaysInsideHome,
    usesDirectClientLocalPath: false,
    usesEncryptedRelay: !mediaStaysInsideHome && request.controllerIsRemote,
    survivesControllerDisconnect,
  };
}
