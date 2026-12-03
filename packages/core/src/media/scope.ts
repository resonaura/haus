/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { DiscoveryScope, MediaDiscoveryObservation, PhysicalMediaDevice } from './types.js';

export interface NetworkSignature {
  readonly networkId: string;
  readonly interfaceName: string;
  readonly addressFamily: 'ipv4' | 'ipv6' | 'dual';
  readonly cidrPrefix?: string;
  readonly gatewayMac?: string;
  readonly wifiBssid?: string;
  readonly vlanId?: number;
  readonly isVpn?: boolean;
  readonly verifiedHomeIds: readonly string[];
}

/**
 * Computes a network scope identifier without assuming that matching RFC1918 subnets
 * (e.g. two different homes both using 192.168.1.0/24) are the same physical network.
 */
export function computeNetworkScopeId(input: {
  readonly homeId?: string;
  readonly verifiedHubFingerprint?: string;
  readonly gatewayMac?: string;
  readonly wifiBssid?: string;
  readonly interfaceName?: string;
  readonly cidrPrefix?: string;
  readonly vlanId?: number;
}): string {
  if (input.homeId && input.verifiedHubFingerprint) {
    const vlan = input.vlanId !== undefined ? `:vlan${input.vlanId}` : '';
    return `home-lan:${input.homeId}:${input.verifiedHubFingerprint.slice(0, 16)}${vlan}`;
  }
  const l2Anchor =
    input.wifiBssid?.trim().toLowerCase() ||
    input.gatewayMac?.trim().toLowerCase() ||
    'unverified-l2';
  const iface = input.interfaceName?.trim() || 'net0';
  const prefix = input.cidrPrefix?.trim() || 'local';
  const vlan = input.vlanId !== undefined ? `:vlan${input.vlanId}` : '';
  return `client-net:${l2Anchor}:${iface}:${prefix}${vlan}`;
}

export function areSameHomeNetwork(a: NetworkSignature, b: NetworkSignature): boolean {
  if (a.isVpn || b.isVpn) {
    return (
      a.networkId === b.networkId && a.verifiedHomeIds.some((id) => b.verifiedHomeIds.includes(id))
    );
  }
  if (a.verifiedHomeIds.length > 0 && b.verifiedHomeIds.length > 0) {
    return a.verifiedHomeIds.some((id) => b.verifiedHomeIds.includes(id));
  }
  // Never conclude two networks are the same home solely from matching CIDR prefixes!
  if (a.gatewayMac && b.gatewayMac && a.gatewayMac.toLowerCase() === b.gatewayMac.toLowerCase()) {
    return a.vlanId === b.vlanId;
  }
  if (a.wifiBssid && b.wifiBssid && a.wifiBssid.toLowerCase() === b.wifiBssid.toLowerCase()) {
    return true;
  }
  return false;
}

/**
 * Prunes expired observations and immediately invalidates client-local nearby observations
 * when the client roams onto a different network signature.
 */
export function pruneClientAndClusterObservations(
  observations: readonly MediaDiscoveryObservation[],
  options: {
    readonly now: number;
    readonly activeClientNetworks?: ReadonlyMap<string, string>;
  },
): readonly MediaDiscoveryObservation[] {
  return observations.filter((obs) => {
    if (obs.expiresAt <= options.now) return false;
    if (obs.observerKind === 'client' && options.activeClientNetworks) {
      const currentNet = options.activeClientNetworks.get(obs.observerId);
      if (currentNet !== undefined && currentNet !== obs.networkId) {
        return false;
      }
    }
    return true;
  });
}

export interface PartitionedDestinations {
  readonly homeDevices: readonly PhysicalMediaDevice[];
  readonly discoveredHomeCandidates: readonly PhysicalMediaDevice[];
  readonly nearbyDevices: readonly PhysicalMediaDevice[];
  readonly remoteAuthorizedDevices: readonly PhysicalMediaDevice[];
}

export function partitionDestinationsByScope(
  devices: readonly PhysicalMediaDevice[],
): PartitionedDestinations {
  const homeDevices: PhysicalMediaDevice[] = [];
  const discoveredHomeCandidates: PhysicalMediaDevice[] = [];
  const nearbyDevices: PhysicalMediaDevice[] = [];
  const remoteAuthorizedDevices: PhysicalMediaDevice[] = [];

  for (const device of devices) {
    switch (device.scope) {
      case 'home-existing':
        homeDevices.push(device);
        break;
      case 'home-new':
        discoveredHomeCandidates.push(device);
        break;
      case 'client-local':
        nearbyDevices.push(device);
        break;
      case 'remote-authorized':
        remoteAuthorizedDevices.push(device);
        break;
    }
  }

  return {
    homeDevices,
    discoveredHomeCandidates,
    nearbyDevices,
    remoteAuthorizedDevices,
  };
}

export function canPersistInHomeRegistry(scope: DiscoveryScope): boolean {
  return scope === 'home-existing' || scope === 'home-new';
}
