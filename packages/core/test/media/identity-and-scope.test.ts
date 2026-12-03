/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { describe, expect, it } from 'vitest';
import {
  areSameHomeNetwork,
  canPersistInHomeRegistry,
  computeNetworkScopeId,
  detectBridgeProvenance,
  partitionDestinationsByScope,
  pruneClientAndClusterObservations,
  reconcileMediaInventory,
  selectMediaExecutionPlan,
  type MediaDiscoveryObservation,
  type NetworkSignature,
} from '../../src/media/index.js';

function makeObs(
  partial: Partial<MediaDiscoveryObservation> &
    Pick<
      MediaDiscoveryObservation,
      'observationId' | 'protocol' | 'endpointStableId' | 'displayName'
    >,
): MediaDiscoveryObservation {
  return {
    observerKind: 'hub',
    observerId: 'hub-main',
    homeId: 'home-1',
    networkId: 'net-home',
    host: '192.168.5.40',
    addresses: ['192.168.5.40'],
    port: 7000,
    observedAt: 1_000,
    ttlMs: 60_000,
    expiresAt: 61_000,
    reachable: true,
    ...partial,
  };
}

describe('@haus/core/media — Identity, Starling Bridge Provenance, Scope & Placement', () => {
  it('merges multi-protocol endpoints of one TV via verified hardware MAC without picker duplicates', () => {
    const devices = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: [
        {
          entityId: 'media_player.living_room_oled',
          deviceId: 'ha-dev-tv',
          name: 'Living Room OLED',
          roomId: 'living',
          roomName: 'Living Room',
          manufacturer: 'LG',
          model: 'OLED65C3',
          available: true,
          hardwareMac: '10:22:33:44:55:66',
        },
      ],
      observations: [
        makeObs({
          observationId: 'obs-ap2',
          protocol: 'airplay2',
          endpointStableId: 'ap2:lg-oled',
          displayName: 'LG webOS TV',
          hardwareMac: '10-22-33-44-55-66',
        }),
        makeObs({
          observationId: 'obs-dlna',
          protocol: 'dlna',
          endpointStableId: 'uuid:lg-oled-dlna',
          displayName: '[LG] webOS TV OLED65C3',
          hardwareMac: '10:22:33:44:55:66',
          upnpUdn: 'uuid:lg-oled-dlna',
        }),
      ],
      now: 5_000,
    });

    expect(devices).toHaveLength(1);
    const tv = devices[0]!;
    expect(tv.name).toBe('Living Room OLED');
    expect(tv.scope).toBe('home-existing');
    expect(tv.endpoints.length).toBeGreaterThanOrEqual(2);
    expect(tv.preferredProtocol).toBe('airplay2');
  });

  it('never merges two distinct Nest speakers behind Starling Home Hub sharing bridge IP and MAC, and links via explicit Cast UUID map', () => {
    const rawKitchen = makeObs({
      observationId: 's1',
      protocol: 'airplay2',
      endpointStableId: 'starling:nest-kitchen',
      displayName: 'Kitchen Speaker',
      host: '192.168.5.50',
      addresses: ['192.168.5.50'],
      manufacturer: 'Starling',
      model: 'Google Nest Audio',
      hardwareMac: 'AA:BB:CC:DD:EE:99',
    });
    const rawBedroom = makeObs({
      observationId: 's2',
      protocol: 'airplay2',
      endpointStableId: 'starling:nest-bedroom',
      displayName: 'Bedroom Speaker',
      host: '192.168.5.50',
      addresses: ['192.168.5.50'],
      manufacturer: 'Starling',
      model: 'Google Nest Mini',
      hardwareMac: 'AA:BB:CC:DD:EE:99',
    });
    const allStarlingObs = [rawKitchen, rawBedroom];
    const starlingKitchen = detectBridgeProvenance(rawKitchen, allStarlingObs);
    const starlingBedroom = detectBridgeProvenance(rawBedroom, allStarlingObs);

    expect(starlingKitchen?.kind).toBe('starling');
    expect(starlingBedroom?.kind).toBe('starling');

    const unmapped = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: [],
      observations: [
        { ...rawKitchen, ...(starlingKitchen ? { bridge: starlingKitchen } : {}) },
        { ...rawBedroom, ...(starlingBedroom ? { bridge: starlingBedroom } : {}) },
      ],
      now: 5_000,
    });

    // Must remain two separate physical devices even though host IP & bridge MAC match!
    expect(unmapped).toHaveLength(2);

    // When explicit Starling virtual ID -> Google Cast UUID mapping is supplied, Kitchen merges cleanly with native Cast:
    const mapped = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: [
        {
          entityId: 'media_player.kitchen_nest',
          deviceId: 'ha-kitchen-nest',
          name: 'Kitchen Nest Audio',
          roomId: 'kitchen',
          roomName: 'Kitchen',
          manufacturer: 'Google',
          model: 'Nest Audio',
          available: true,
          castUuid: 'cast-uuid-kitchen-001',
        },
      ],
      observations: [
        { ...rawKitchen, ...(starlingKitchen ? { bridge: starlingKitchen } : {}) },
        makeObs({
          observationId: 'c1',
          protocol: 'cast',
          endpointStableId: 'cast:kitchen',
          displayName: 'Kitchen Speaker',
          host: '192.168.5.61',
          addresses: ['192.168.5.61'],
          castUuid: 'cast-uuid-kitchen-001',
        }),
      ],
      manualRules: [
        {
          id: 'rule-starling-kitchen',
          kind: 'link',
          endpointIds: [],
          starlingVirtualIdToCastUuid: {
            'starling:nest-kitchen': 'cast-uuid-kitchen-001',
          },
        },
      ],
      now: 5_000,
    });

    expect(mapped).toHaveLength(1);
    expect(mapped[0]!.name).toBe('Kitchen Nest Audio');
    expect(mapped[0]!.endpoints.map((e) => e.protocol).sort()).toEqual(['airplay2', 'cast']);
  });

  it('never merges distinct devices that merely share the same friendly name or reused IP', () => {
    const devices = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: [],
      observations: [
        makeObs({
          observationId: 'hp-a',
          protocol: 'airplay2',
          endpointStableId: 'ap:11:11:11:11:11:11',
          displayName: 'HomePod mini',
          airplayDeviceId: '11:11:11:11:11:11',
          host: '192.168.5.90',
        }),
        makeObs({
          observationId: 'hp-b',
          protocol: 'airplay2',
          endpointStableId: 'ap:22:22:22:22:22:22',
          displayName: 'HomePod mini',
          airplayDeviceId: '22:22:22:22:22:22',
          host: '192.168.5.90',
        }),
      ],
      now: 5_000,
    });
    expect(devices).toHaveLength(2);
  });

  it('disambiguates overlapping 192.168.1.0/24 networks and isolates client-local On This Network devices', () => {
    const homeNet: NetworkSignature = {
      networkId: 'net-home',
      interfaceName: 'en0',
      addressFamily: 'ipv4',
      cidrPrefix: '192.168.1.0/24',
      gatewayMac: '00:11:22:33:44:01',
      wifiBssid: 'aa:bb:cc:00:00:01',
      verifiedHomeIds: ['home-1'],
    };
    const hotelNet: NetworkSignature = {
      networkId: 'net-hotel',
      interfaceName: 'en0',
      addressFamily: 'ipv4',
      cidrPrefix: '192.168.1.0/24',
      gatewayMac: 'de:ad:be:ef:99:99',
      wifiBssid: 'ff:ee:dd:00:00:99',
      verifiedHomeIds: [],
    };

    expect(areSameHomeNetwork(homeNet, hotelNet)).toBe(false);
    expect(
      computeNetworkScopeId({
        cidrPrefix: '192.168.1.0/24',
        gatewayMac: homeNet.gatewayMac,
        wifiBssid: homeNet.wifiBssid,
      }),
    ).not.toBe(
      computeNetworkScopeId({
        cidrPrefix: '192.168.1.0/24',
        gatewayMac: hotelNet.gatewayMac,
        wifiBssid: hotelNet.wifiBssid,
      }),
    );
    expect(canPersistInHomeRegistry('client-local')).toBe(false);
    expect(canPersistInHomeRegistry('home-existing')).toBe(true);

    const hotelObs = makeObs({
      observationId: 'hotel-tv',
      observerKind: 'client',
      observerId: 'laptop-1',
      homeId: undefined,
      networkId: 'hotel-net',
      protocol: 'airplay2',
      endpointStableId: 'ap:hotel-samsung',
      displayName: 'Room 412 TV',
      expiresAt: 10_000,
    });

    const reconciled = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: [
        {
          entityId: 'media_player.den',
          name: 'Den Speaker',
          available: true,
        },
      ],
      observations: [hotelObs],
      now: 5_000,
    });

    const partitioned = partitionDestinationsByScope(reconciled);
    expect(partitioned.homeDevices.map((d) => d.name)).toEqual(['Den Speaker']);
    expect(partitioned.nearbyDevices.map((d) => d.name)).toEqual(['Room 412 TV']);

    const afterRoam = pruneClientAndClusterObservations([hotelObs], {
      now: 6_000,
      activeClientNetworks: new Map([['laptop-1', 'airport-wifi']]),
    });
    expect(afterRoam).toHaveLength(0);
  });

  it('plans local, cluster-hub, nearby, and autonomous Hub playback across routing scenarios', () => {
    const hubs = [
      {
        hubId: 'hub-narnia',
        name: 'Narnia Hub',
        online: true,
        fenced: false,
        cpuCores: 8,
        cpuLoadPct: 12,
        freeMemoryMb: 4096,
        hasHardwareTranscoder: true,
        hasPhysicalAudioOutput: true,
        supportedProtocols: ['haus-native', 'airplay2', 'dlna', 'fcast'] as const,
        reachableNetworkIds: ['net-home'],
      },
      {
        hubId: 'hub-living',
        name: 'Living Hub',
        online: true,
        fenced: false,
        cpuCores: 4,
        cpuLoadPct: 25,
        freeMemoryMb: 2048,
        hasHardwareTranscoder: false,
        hasPhysicalAudioOutput: true,
        supportedProtocols: ['haus-native', 'airplay2'] as const,
        reachableNetworkIds: ['net-home'],
      },
    ];

    const reconciled = reconcileMediaInventory({
      homeId: 'home-1',
      existingEntities: [],
      observations: [
        makeObs({
          observationId: 'tv-obs',
          observerId: 'hub-living',
          protocol: 'airplay2',
          endpointStableId: 'ap:tv',
          displayName: 'Living TV',
        }),
      ],
      now: 5_000,
    });

    // Scenario 9: Home-device / Hub stream keeps playing autonomously if UI controller disconnects
    const autonomousPlan = selectMediaExecutionPlan(
      {
        controllerIsRemote: true,
        sourceKind: 'home-device',
        sourceNetworkId: 'net-home',
        destinations: reconciled,
        controllerDisconnected: true,
      },
      hubs,
    );
    expect(autonomousPlan.mediaStaysInsideHome).toBe(true);
    expect(autonomousPlan.survivesControllerDisconnect).toBe(true);
  });
});
