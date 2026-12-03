/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { MEDIA_PROTOCOL_CAPABILITIES } from './capabilities.js';
import type { MediaProtocolEndpoint, MediaProtocolId, PhysicalMediaDevice } from './types.js';

export interface ProtocolSelectionIntent {
  readonly mode:
    'live-audio' | 'url-playback' | 'file-playback' | 'intercom' | 'cinema' | 'multiroom';
  readonly requiredChannels?: number;
  readonly remoteClient?: boolean;
  readonly peerProtocolsInGroup?: readonly MediaProtocolId[];
}

export interface ProtocolSelectionResult {
  readonly endpoint?: MediaProtocolEndpoint;
  readonly protocol?: MediaProtocolId;
  readonly score: number;
  readonly reason: string;
}

export function selectOptimalEndpointProtocol(
  device: Pick<PhysicalMediaDevice, 'endpoints' | 'protocolOverride'>,
  intent: ProtocolSelectionIntent,
): ProtocolSelectionResult {
  const reachable = device.endpoints.filter((endpoint) => endpoint.reachable);
  if (reachable.length === 0) {
    return { score: 0, reason: 'no_reachable_endpoints' };
  }

  if (device.protocolOverride) {
    const overridden = reachable.find((ep) => ep.protocol === device.protocolOverride);
    if (overridden) {
      return {
        endpoint: overridden,
        protocol: overridden.protocol,
        score: 1000,
        reason: 'user_protocol_override',
      };
    }
  }

  let best: { endpoint: MediaProtocolEndpoint; score: number; reason: string } | undefined;

  for (const endpoint of reachable) {
    const caps = MEDIA_PROTOCOL_CAPABILITIES[endpoint.protocol];
    if (!caps.sender) continue;
    if (intent.mode === 'live-audio' && !caps.liveAudio) continue;
    if (intent.mode === 'url-playback' && !caps.urlPlayback) continue;
    if (intent.mode === 'file-playback' && !caps.filePlayback) continue;
    if (intent.remoteClient && !caps.remoteConnectivity && endpoint.scope === 'client-local') {
      continue;
    }

    let score = 100;
    let reason = 'automatic_capability_match';

    // Prefer direct native endpoints over bridge-translated endpoints unless sync requires it.
    if (endpoint.bridge) {
      score -= 35;
      reason = 'bridged_endpoint_penalty';
    }

    switch (endpoint.protocol) {
      case 'physical':
        score += 95;
        reason = 'direct_hardware_output';
        break;
      case 'haus-native':
        score += 90;
        reason = 'lossless_low_latency_haus_transport';
        break;
      case 'airplay2':
        score += intent.mode === 'multiroom' ? 75 : 65;
        break;
      case 'sonos':
        score += intent.mode === 'url-playback' ? 72 : 58;
        break;
      case 'cast':
        score += intent.mode === 'url-playback' ? 74 : 56;
        break;
      case 'fcast':
        score += intent.mode === 'url-playback' ? 68 : 54;
        break;
      case 'airplay1':
        score += 42;
        break;
      case 'dlna':
        score += intent.mode === 'url-playback' ? 50 : 35;
        break;
      case 'camera-talkback':
        score += intent.mode === 'intercom' ? 85 : 10;
        break;
      case 'bluetooth':
        score += 25;
        break;
    }

    // Group sync affinity: if all peers in a multiroom group use AirPlay 2 or Cast, favor matching clock domain.
    if (intent.peerProtocolsInGroup?.includes(endpoint.protocol)) {
      score += 45;
      reason = 'homogeneous_clock_domain_affinity';
    }

    if (intent.mode === 'cinema' || intent.mode === 'intercom') {
      score -= Math.min(60, Math.round(caps.typicalLatencyMs / 25));
    }

    const maxCh = endpoint.maxChannels ?? caps.maxChannels;
    if (intent.requiredChannels && maxCh >= intent.requiredChannels) {
      score += 30;
    }

    if (!best || score > best.score) {
      best = { endpoint, score, reason };
    }
  }

  if (!best) {
    return { score: 0, reason: 'no_protocol_supports_intent' };
  }

  return {
    endpoint: best.endpoint,
    protocol: best.endpoint.protocol,
    score: best.score,
    reason: best.reason,
  };
}
