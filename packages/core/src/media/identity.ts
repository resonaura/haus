/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  detectBridgeProvenance,
  inferMediaDeviceCategory,
  normalizeCleanId,
  normalizeCleanMac,
} from './bridge-provenance.js';
import { MEDIA_PROTOCOL_CAPABILITIES, selectOptimalEndpointProtocol } from './capabilities.js';
import type {
  MediaDeviceCategory,
  MediaDiscoveryObservation,
  MediaProtocolEndpoint,
  MediaProtocolId,
  PhysicalMediaDevice,
  ReconciliationEvidence,
} from './types.js';

export {
  detectBridgeProvenance,
  inferMediaDeviceCategory,
  normalizeCleanId,
  normalizeCleanMac,
} from './bridge-provenance.js';

export interface ExistingHomeMediaEntity {
  readonly entityId: string;
  readonly hausId?: string;
  readonly deviceId?: string;
  readonly name: string;
  readonly roomId?: string;
  readonly roomName?: string;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly platform?: string;
  readonly available: boolean;
  readonly castUuid?: string;
  readonly airplayDeviceId?: string;
  readonly upnpUdn?: string;
  readonly hardwareMac?: string;
  readonly serialNumber?: string;
  readonly isCamera?: boolean;
  readonly supportsTalkback?: boolean;
}

export interface ManualIdentityRule {
  readonly id: string;
  readonly kind: 'link' | 'unlink';
  readonly endpointIds: readonly string[];
  readonly targetPhysicalDeviceId?: string;
  readonly starlingVirtualIdToCastUuid?: Readonly<Record<string, string>>;
}

export interface ReconcileMediaInventoryInput {
  readonly homeId?: string;
  readonly existingEntities: readonly ExistingHomeMediaEntity[];
  readonly observations: readonly MediaDiscoveryObservation[];
  readonly manualRules?: readonly ManualIdentityRule[];
  readonly protocolOverrides?: Readonly<Record<string, MediaProtocolId>>;
  readonly now?: number;
}

interface MutableDevice {
  id: string;
  homeId?: string;
  scope: PhysicalMediaDevice['scope'];
  name: string;
  roomId?: string;
  roomName?: string;
  category: MediaDeviceCategory;
  manufacturer?: string;
  model?: string;
  haDeviceId?: string;
  primaryEntityId?: string;
  entityIds: string[];
  cameraEntityId?: string;
  hubId?: string;
  endpoints: MediaProtocolEndpoint[];
  evidence: ReconciliationEvidence[];
  conflicts: string[];
  available: boolean;
  supportsMicrophone: boolean;
  supportsSpeaker: boolean;
  supportsVideo: boolean;
}

/**
 * Reconciles existing HA/Haus registry entities and multi-hub / client-local protocol observations
 * into physical devices without ever merging by display name, IP address, hostname, or fuzzy model.
 */
export function reconcileMediaInventory(
  input: ReconcileMediaInventoryInput,
): readonly PhysicalMediaDevice[] {
  const now = input.now ?? Date.now();
  const activeObs = input.observations.filter((obs) => obs.expiresAt > now);
  const unlinkedPairs = new Set<string>();
  const manualEndpointTarget = new Map<string, string>();
  const starlingMap = new Map<string, string>();

  for (const rule of input.manualRules ?? []) {
    if (rule.kind === 'unlink') {
      for (let i = 0; i < rule.endpointIds.length; i++) {
        for (let j = i + 1; j < rule.endpointIds.length; j++) {
          unlinkedPairs.add(`${rule.endpointIds[i]!}::${rule.endpointIds[j]!}`);
          unlinkedPairs.add(`${rule.endpointIds[j]!}::${rule.endpointIds[i]!}`);
        }
      }
    } else if (rule.kind === 'link' && rule.targetPhysicalDeviceId) {
      for (const epId of rule.endpointIds)
        manualEndpointTarget.set(epId, rule.targetPhysicalDeviceId);
    }
    for (const [virtId, castUuid] of Object.entries(rule.starlingVirtualIdToCastUuid ?? {})) {
      const cleanVirt = normalizeCleanId(virtId);
      const cleanCast = normalizeCleanId(castUuid);
      if (cleanVirt && cleanCast) starlingMap.set(cleanVirt, cleanCast);
    }
  }

  const endpointGroups = new Map<string, MediaDiscoveryObservation[]>();
  for (const obs of activeObs) {
    const scopePrefix =
      obs.observerKind === 'client' && !obs.homeId
        ? `client:${obs.networkId}`
        : `home:${obs.homeId ?? input.homeId ?? 'default'}`;
    const key = `${scopePrefix}::${obs.protocol}::${obs.endpointStableId}`;
    endpointGroups.set(key, [...(endpointGroups.get(key) ?? []), obs]);
  }

  const devices = new Map<string, MutableDevice>();
  const byHaDeviceId = new Map<string, string>();
  const byEntityId = new Map<string, string>();
  const byCastUuid = new Map<string, string>();
  const byAirplayId = new Map<string, string>();
  const byUpnpUdn = new Map<string, string>();
  const byMac = new Map<string, string>();
  const bySerial = new Map<string, string>();

  for (const entity of input.existingEntities) {
    const existingId =
      (entity.deviceId ? byHaDeviceId.get(entity.deviceId) : undefined) ??
      byEntityId.get(entity.entityId);
    const id =
      existingId ??
      entity.hausId ??
      (entity.deviceId ? `device:${entity.deviceId}` : `entity:${entity.entityId}`);
    const existing = devices.get(id);
    if (existing) {
      if (!existing.entityIds.includes(entity.entityId)) existing.entityIds.push(entity.entityId);
      if (entity.isCamera) existing.cameraEntityId = entity.entityId;
      if (!existing.primaryEntityId && !entity.isCamera) existing.primaryEntityId = entity.entityId;
      existing.available = existing.available || entity.available;
      byEntityId.set(entity.entityId, id);
      continue;
    }

    const castUuid = normalizeCleanId(entity.castUuid);
    const airplayId = normalizeCleanId(entity.airplayDeviceId);
    const upnpUdn = normalizeCleanId(entity.upnpUdn);
    const mac = normalizeCleanMac(entity.hardwareMac);
    const serial = normalizeCleanId(entity.serialNumber);
    const category = inferMediaDeviceCategory({
      model: entity.model,
      manufacturer: entity.manufacturer,
      name: entity.name,
      isCamera: entity.isCamera,
    });

    const record: MutableDevice = {
      id,
      homeId: input.homeId,
      scope: 'home-existing',
      name: entity.name,
      roomId: entity.roomId,
      roomName: entity.roomName,
      category,
      manufacturer: entity.manufacturer,
      model: entity.model,
      haDeviceId: entity.deviceId,
      primaryEntityId: entity.isCamera ? undefined : entity.entityId,
      entityIds: [entity.entityId],
      cameraEntityId: entity.isCamera ? entity.entityId : undefined,
      endpoints: [],
      evidence: [],
      conflicts: [],
      available: entity.available,
      supportsMicrophone: Boolean(entity.isCamera),
      supportsSpeaker: entity.isCamera ? Boolean(entity.supportsTalkback) : true,
      supportsVideo: category === 'tv' || category === 'display' || Boolean(entity.isCamera),
    };

    if (entity.platform === 'sonos' || (entity.isCamera && entity.supportsTalkback)) {
      const protocol = entity.platform === 'sonos' ? 'sonos' : 'camera-talkback';
      record.endpoints.push({
        endpointId: `${protocol}:${entity.entityId}`,
        physicalDeviceId: id,
        protocol,
        displayName: entity.name,
        scope: 'home-existing',
        addresses: [],
        port: entity.platform === 'sonos' ? 1400 : 0,
        discoveringHubIds: [],
        clientObserverIds: [],
        networkIds: [],
        reachable: entity.available,
        lastSeenAt: now,
        expiresAt: now + 300_000,
        trustClassification: 'production',
      });
    }

    devices.set(id, record);
    if (entity.deviceId) byHaDeviceId.set(entity.deviceId, id);
    byEntityId.set(entity.entityId, id);
    if (castUuid) byCastUuid.set(castUuid, id);
    if (airplayId) byAirplayId.set(airplayId, id);
    if (upnpUdn) byUpnpUdn.set(upnpUdn, id);
    if (mac) byMac.set(mac, id);
    if (serial) bySerial.set(serial, id);
  }

  const sortedGroups = [...endpointGroups.entries()].sort(([, a], [, b]) => {
    const aBridge = detectBridgeProvenance(a[0]!, activeObs) ? 1 : 0;
    const bBridge = detectBridgeProvenance(b[0]!, activeObs) ? 1 : 0;
    return aBridge - bBridge;
  });

  for (const [endpointKey, group] of sortedGroups) {
    const lead = group[0]!;
    const bridge = detectBridgeProvenance(lead, activeObs);
    const isClientOnly = group.every((obs) => obs.observerKind === 'client' && !obs.homeId);
    const castUuid = normalizeCleanId(lead.castUuid ?? lead.txt?.id);
    const airplayId = normalizeCleanId(lead.airplayDeviceId ?? lead.txt?.deviceid);
    const upnpUdn = normalizeCleanId(lead.upnpUdn);
    const verifiedMac = bridge ? undefined : normalizeCleanMac(lead.hardwareMac);
    const serial = bridge ? undefined : normalizeCleanId(lead.serialNumber);

    let matchedDeviceId: string | undefined;
    let evidence: ReconciliationEvidence | undefined;
    const addEv = (kind: ReconciliationEvidence['kind'], value: string, confidence: number) => ({
      kind,
      value,
      confidence,
      sourceEndpointId: endpointKey,
    });

    const manualTarget =
      manualEndpointTarget.get(endpointKey) ?? manualEndpointTarget.get(lead.endpointStableId);
    if (manualTarget && devices.has(manualTarget)) {
      matchedDeviceId = manualTarget;
      evidence = addEv('manual-link', manualTarget, 1.0);
    }

    if (!matchedDeviceId && !isClientOnly) {
      if (lead.haDeviceId && byHaDeviceId.has(lead.haDeviceId)) {
        matchedDeviceId = byHaDeviceId.get(lead.haDeviceId);
        evidence = addEv('registry-device-id', lead.haDeviceId, 1.0);
      } else if (lead.haEntityId && byEntityId.has(lead.haEntityId)) {
        matchedDeviceId = byEntityId.get(lead.haEntityId);
        evidence = addEv('ha-entity-id', lead.haEntityId, 1.0);
      } else if (castUuid && byCastUuid.has(castUuid)) {
        matchedDeviceId = byCastUuid.get(castUuid);
        evidence = addEv('cast-uuid', castUuid, 0.98);
      } else if (bridge?.kind === 'starling') {
        const cleanVirtualId = normalizeCleanId(bridge.virtualEndpointId);
        const mappedCast =
          (airplayId ? starlingMap.get(airplayId) : undefined) ??
          (cleanVirtualId ? starlingMap.get(cleanVirtualId) : undefined) ??
          normalizeCleanId(lead.txt?.cast_uuid ?? lead.txt?.google_cast_id);
        if (mappedCast && byCastUuid.has(mappedCast)) {
          matchedDeviceId = byCastUuid.get(mappedCast);
          evidence = addEv(
            'starling-virtual-map',
            `${airplayId ?? lead.endpointStableId}->${mappedCast}`,
            0.95,
          );
        } else if (airplayId && byAirplayId.has(airplayId)) {
          matchedDeviceId = byAirplayId.get(airplayId);
          evidence = addEv('airplay-device-id', airplayId, 0.94);
        }
      } else if (airplayId && byAirplayId.has(airplayId)) {
        matchedDeviceId = byAirplayId.get(airplayId);
        evidence = addEv('airplay-device-id', airplayId, 0.95);
      } else if (upnpUdn && byUpnpUdn.has(upnpUdn)) {
        matchedDeviceId = byUpnpUdn.get(upnpUdn);
        evidence = addEv('upnp-udn', upnpUdn, 0.95);
      } else if (verifiedMac && byMac.has(verifiedMac)) {
        matchedDeviceId = byMac.get(verifiedMac);
        evidence = addEv('verified-mac', verifiedMac, 0.92);
      } else if (serial && bySerial.has(serial)) {
        matchedDeviceId = bySerial.get(serial);
        evidence = addEv('serial-number', serial, 0.9);
      }
    }

    if (matchedDeviceId) {
      const targetDev = devices.get(matchedDeviceId);
      if (
        targetDev?.endpoints.some(
          (ep) =>
            unlinkedPairs.has(`${ep.endpointId}::${endpointKey}`) ||
            unlinkedPairs.has(`${ep.endpointId}::${lead.endpointStableId}`),
        )
      ) {
        matchedDeviceId = undefined;
        evidence = undefined;
      }
    }

    const scope: PhysicalMediaDevice['scope'] = isClientOnly
      ? 'client-local'
      : matchedDeviceId && devices.get(matchedDeviceId)?.primaryEntityId
        ? 'home-existing'
        : 'home-new';
    const physicalId =
      matchedDeviceId ??
      (isClientOnly
        ? `nearby:${lead.networkId}:${lead.protocol}:${lead.endpointStableId}`
        : `discovered:${lead.protocol}:${lead.endpointStableId}`);

    const endpoint: MediaProtocolEndpoint = {
      endpointId: endpointKey,
      physicalDeviceId: physicalId,
      protocol: lead.protocol,
      displayName: lead.displayName,
      scope,
      addresses: [
        ...new Set(group.flatMap((obs) => (obs.addresses.length ? obs.addresses : [obs.host]))),
      ],
      port: lead.port,
      discoveringHubIds: [
        ...new Set(group.filter((o) => o.observerKind === 'hub').map((o) => o.observerId)),
      ],
      clientObserverIds: [
        ...new Set(group.filter((o) => o.observerKind === 'client').map((o) => o.observerId)),
      ],
      networkIds: [...new Set(group.map((o) => o.networkId))],
      reachable: group.some((o) => o.reachable),
      lastSeenAt: Math.max(...group.map((o) => o.observedAt)),
      expiresAt: Math.max(...group.map((o) => o.expiresAt)),
      ...(bridge ? { bridge } : {}),
      trustClassification: MEDIA_PROTOCOL_CAPABILITIES[lead.protocol].trustClassification,
    };

    const existingDevice = devices.get(physicalId);
    if (existingDevice) {
      existingDevice.endpoints.push(endpoint);
      if (evidence) existingDevice.evidence.push(evidence);
      existingDevice.available = existingDevice.available || endpoint.reachable;
      existingDevice.supportsSpeaker = true;
      if (MEDIA_PROTOCOL_CAPABILITIES[lead.protocol].video) existingDevice.supportsVideo = true;
    } else {
      const category = inferMediaDeviceCategory({
        model: lead.model,
        manufacturer: lead.manufacturer,
        name: lead.displayName,
      });
      devices.set(physicalId, {
        id: physicalId,
        homeId: isClientOnly ? undefined : input.homeId,
        scope,
        name: lead.displayName,
        category,
        manufacturer: bridge?.targetManufacturer ?? lead.manufacturer,
        model: bridge?.targetModel ?? lead.model,
        entityIds: lead.haEntityId ? [lead.haEntityId] : [],
        endpoints: [endpoint],
        evidence: evidence ? [evidence] : [],
        conflicts: [],
        available: endpoint.reachable,
        supportsMicrophone: false,
        supportsSpeaker: true,
        supportsVideo: category === 'tv' || category === 'display',
      });
      if (!isClientOnly) {
        if (castUuid && !byCastUuid.has(castUuid)) byCastUuid.set(castUuid, physicalId);
        if (airplayId && !byAirplayId.has(airplayId)) byAirplayId.set(airplayId, physicalId);
        if (upnpUdn && !byUpnpUdn.has(upnpUdn)) byUpnpUdn.set(upnpUdn, physicalId);
        if (verifiedMac && !byMac.has(verifiedMac)) byMac.set(verifiedMac, physicalId);
        if (serial && !bySerial.has(serial)) bySerial.set(serial, physicalId);
      }
    }
  }

  return [...devices.values()].map((dev) => {
    const protocolOverride = input.protocolOverrides?.[dev.id];
    const preferred = selectOptimalEndpointProtocol(
      { endpoints: dev.endpoints, protocolOverride },
      { mode: 'live-audio' },
    );
    return {
      id: dev.id,
      ...(dev.homeId ? { homeId: dev.homeId } : {}),
      scope: dev.scope,
      name: dev.name,
      ...(dev.roomId ? { roomId: dev.roomId } : {}),
      ...(dev.roomName ? { roomName: dev.roomName } : {}),
      category: dev.category,
      ...(dev.manufacturer ? { manufacturer: dev.manufacturer } : {}),
      ...(dev.model ? { model: dev.model } : {}),
      ...(dev.haDeviceId ? { haDeviceId: dev.haDeviceId } : {}),
      ...(dev.primaryEntityId ? { primaryEntityId: dev.primaryEntityId } : {}),
      entityIds: dev.entityIds,
      ...(dev.cameraEntityId ? { cameraEntityId: dev.cameraEntityId } : {}),
      ...(dev.hubId ? { hubId: dev.hubId } : {}),
      endpoints: dev.endpoints,
      ...(preferred.protocol ? { preferredProtocol: preferred.protocol } : {}),
      ...(protocolOverride ? { protocolOverride } : {}),
      evidence: dev.evidence,
      conflicts: dev.conflicts,
      available: dev.available,
      supportsMicrophone: dev.supportsMicrophone,
      supportsSpeaker: dev.supportsSpeaker,
      supportsVideo: dev.supportsVideo,
    };
  });
}
