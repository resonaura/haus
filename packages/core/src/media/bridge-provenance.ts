/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { BridgeProvenance, MediaDeviceCategory, MediaDiscoveryObservation } from './types.js';

export function normalizeCleanMac(raw?: string): string | undefined {
  if (!raw) return undefined;
  const hex = raw
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return undefined;
  if (hex === '000000000000' || hex === 'ffffffffffff') return undefined;
  const firstOctet = Number.parseInt(hex.slice(0, 2), 16);
  // Locally administered / randomized MACs (bit 1 of first octet) are not hardware-unique across bridges.
  if ((firstOctet & 0x02) !== 0) return undefined;
  return hex.match(/.{2}/g)?.join(':');
}

export function normalizeCleanId(raw?: string): string | undefined {
  if (!raw) return undefined;
  let trimmed = raw
    .trim()
    .toLowerCase()
    .replace(/^uuid:/, '');
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(trimmed)) {
    trimmed = trimmed.replaceAll('-', '');
  }
  return trimmed.length >= 6 ? trimmed : undefined;
}

/**
 * Detects Starling Home Hub, Homebridge, AirConnect, or Matter bridge provenance from discovery observations.
 * Never treats the bridge's IP address or NIC MAC as the target device's physical identity.
 */
export function detectBridgeProvenance(
  obs: MediaDiscoveryObservation,
  allObservations: readonly MediaDiscoveryObservation[],
): BridgeProvenance | undefined {
  if (obs.bridge) return obs.bridge;
  const txt = obs.txt ?? {};
  const mfg = (obs.manufacturer ?? txt.manufacturer ?? txt.am ?? '').toLowerCase();
  const model = (obs.model ?? txt.model ?? txt.md ?? '').toLowerCase();
  const server = (txt.server ?? txt.srcvers ?? '').toLowerCase();

  const sameHostAirPlay = allObservations.filter(
    (other) =>
      other.host === obs.host &&
      other.networkId === obs.networkId &&
      (other.protocol === 'airplay1' || other.protocol === 'airplay2'),
  );
  const distinctAirPlayIdsOnHost = new Set(
    sameHostAirPlay
      .map((item) => item.airplayDeviceId ?? item.txt?.deviceid ?? item.endpointStableId)
      .filter(Boolean),
  );

  const looksLikeGoogleTargetOnAirPlay =
    (obs.protocol === 'airplay1' || obs.protocol === 'airplay2') &&
    (/\b(?:nest|chromecast|google\s+(?:home|tv|audio|mini|max))\b/i.test(
      `${obs.manufacturer ?? ''} ${obs.model ?? ''} ${txt.model ?? ''}`,
    ) ||
      mfg.includes('starling') ||
      server.includes('starling'));

  if (
    looksLikeGoogleTargetOnAirPlay ||
    (distinctAirPlayIdsOnHost.size > 1 &&
      (obs.protocol === 'airplay1' || obs.protocol === 'airplay2') &&
      /starling|nest|google/i.test(`${mfg} ${model} ${server}`))
  ) {
    return {
      kind: 'starling',
      bridgeHost: obs.host,
      bridgeName: 'Starling Home Hub',
      virtualEndpointId: obs.airplayDeviceId ?? txt.deviceid ?? txt.pi ?? obs.endpointStableId,
      targetManufacturer: obs.manufacturer ?? 'Google',
      targetModel: obs.model ?? txt.model,
    };
  }

  if (mfg.includes('airconnect') || server.includes('aircast') || server.includes('airupnp')) {
    return {
      kind: 'airconnect',
      bridgeHost: obs.host,
      bridgeName: 'AirConnect Bridge',
      virtualEndpointId: obs.airplayDeviceId ?? obs.endpointStableId,
      targetManufacturer: obs.manufacturer,
      targetModel: obs.model,
    };
  }

  if (mfg.includes('homebridge') || model.includes('homebridge')) {
    return {
      kind: 'homebridge',
      bridgeHost: obs.host,
      bridgeName: 'Homebridge',
      virtualEndpointId: obs.airplayDeviceId ?? obs.endpointStableId,
    };
  }

  return undefined;
}

export function inferMediaDeviceCategory(input: {
  readonly model?: string;
  readonly manufacturer?: string;
  readonly name?: string;
  readonly isCamera?: boolean;
  readonly isHub?: boolean;
}): MediaDeviceCategory {
  if (input.isCamera) return 'camera';
  if (input.isHub) return 'hub';
  const context =
    `${input.manufacturer ?? ''} ${input.model ?? ''} ${input.name ?? ''}`.toLowerCase();
  if (/\b(?:subwoofer|sub\b)/.test(context)) return 'subwoofer';
  if (/\b(?:soundbar|beam|arc|ray|playbar)\b/.test(context)) return 'soundbar';
  if (/\b(?:nest\s+hub|echo\s+show|smart\s+display)\b/.test(context)) return 'display';
  if (
    /\b(?:tv|television|bravia|webos|tizen|roku|apple\s*tv|chromecast\s+with\s+google\s+tv)\b/.test(
      context,
    )
  )
    return 'tv';
  if (/\b(?:avr|receiver|denon|marantz|yamaha|onkyo|anthem|nad|amp|amplifier)\b/.test(context))
    return 'receiver';
  if (/\b(?:macbook|imac|mac\s+studio|mac\s+mini|pc|desktop|workstation|thinkpad)\b/.test(context))
    return 'computer';
  if (/\b(?:iphone|ipad|pixel|galaxy|android)\b/.test(context)) return 'mobile';
  return 'speaker';
}
