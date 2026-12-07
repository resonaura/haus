/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  projectHaMediaPlayerToNowPlaying,
  reconcileMediaInventory,
  reconcileNowPlayingSessions,
  resolveReceiverPhysicalOutputs,
  type CameraTalkbackDestinationConfig,
  type DeviceAudioProfile,
  type ExistingHomeMediaEntity,
  type HubMediaReceiverConfig,
  type IntercomEndpointDescriptor,
  type ManualIdentityRule,
  type MediaDiscoveryObservation,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
  type UnifiedNowPlayingSession,
} from '@haus/core/media';
import type { Preferences } from '@haus/core/preferences';
import type { Device, EntityRegistryEntry, HausAction, Snapshot } from '../types.js';
import { buildAction } from '../view/controls/action.js';

export interface ProjectUniversalMediaOptions {
  readonly homeId?: string;
  readonly hubId?: string;
  readonly hubName?: string;
  readonly observations?: readonly MediaDiscoveryObservation[];
  readonly manualRules?: readonly ManualIdentityRule[];
  readonly protocolOverrides?: Readonly<Record<string, MediaProtocolId>>;
  readonly hausSessions?: readonly UnifiedNowPlayingSession[];
  readonly now?: number;
}

export interface UniversalMediaProjection {
  readonly devices: readonly PhysicalMediaDevice[];
  readonly nowPlayingSessions: readonly UnifiedNowPlayingSession[];
  readonly savedGroups: readonly SavedMediaGroup[];
  readonly deviceProfiles: Readonly<Record<string, DeviceAudioProfile>>;
  readonly intercomEndpoints: readonly IntercomEndpointDescriptor[];
  readonly receiverConfig: HubMediaReceiverConfig;
  readonly deviceVolumesPct: Readonly<Record<string, number>>;
  readonly talkbackHubOptions: readonly { readonly value: string; readonly label: string }[];
  readonly talkbackSpeakerOptions: readonly { readonly value: string; readonly label: string }[];
}

function readIdentifierTuple(raw: unknown): Array<readonly [string, string]> {
  if (!Array.isArray(raw)) return [];
  const out: Array<readonly [string, string]> = [];
  for (const item of raw) {
    if (
      Array.isArray(item) &&
      item.length >= 2 &&
      typeof item[0] === 'string' &&
      typeof item[1] === 'string'
    ) {
      out.push([item[0], item[1]]);
    }
  }
  return out;
}

function extractDeviceIdentifiers(
  device: Device | undefined,
  entry: EntityRegistryEntry | undefined,
): Pick<
  ExistingHomeMediaEntity,
  'castUuid' | 'airplayDeviceId' | 'upnpUdn' | 'hardwareMac' | 'serialNumber'
> {
  let castUuid: string | undefined;
  let airplayDeviceId: string | undefined;
  let upnpUdn: string | undefined;
  let hardwareMac: string | undefined;
  const serialNumber =
    typeof device?.serial_number === 'string' && device.serial_number.trim()
      ? device.serial_number.trim()
      : undefined;

  for (const [domain, value] of readIdentifierTuple(device?.identifiers)) {
    const d = domain.toLowerCase();
    if (d === 'cast') castUuid = value;
    else if (d === 'apple_tv' || d === 'airplay') airplayDeviceId = value;
    else if (d === 'dlna_dmr' || d === 'upnp') upnpUdn = value;
  }

  for (const [connType, value] of readIdentifierTuple(device?.connections)) {
    const c = connType.toLowerCase();
    if (c === 'mac') hardwareMac = value;
    else if (c === 'upnp') upnpUdn = upnpUdn ?? value;
  }

  if (!castUuid && entry?.platform === 'cast' && typeof entry.unique_id === 'string') {
    castUuid = entry.unique_id;
  }

  return {
    ...(castUuid ? { castUuid } : {}),
    ...(airplayDeviceId ? { airplayDeviceId } : {}),
    ...(upnpUdn ? { upnpUdn } : {}),
    ...(hardwareMac ? { hardwareMac } : {}),
    ...(serialNumber ? { serialNumber } : {}),
  };
}

export function buildDefaultHubReceiverConfig(
  hubId: string,
  hubName: string,
  saved?: HubMediaReceiverConfig,
): HubMediaReceiverConfig {
  if (saved) return saved;
  return {
    hubId,
    enabled: true,
    friendlyName: hubName,
    hausIcon: 'speaker',
    airplayCategory: 'speaker',
    physicalOutputDeviceId: 'system-default',
    defaultVolumePct: 45,
    maxVolumePct: 85,
    accessPolicy: 'home-members',
    enabledProtocols: ['haus-native', 'fcast', 'dlna', 'airplay2'],
    arbitrationPolicy: 'prioritize-intercom',
    intercomInterruptionBehavior: 'duck',
    duckingAttenuationDb: -14,
    appleHomeEnabled: false,
  };
}

export function resolveCameraTalkbackDestination(
  cameraEntityId: string,
  preferences: Pick<Preferences, 'cameraTalkbackTargets'>,
): CameraTalkbackDestinationConfig {
  const existing = preferences.cameraTalkbackTargets?.[cameraEntityId];
  if (existing) return existing;
  return {
    cameraEntityId,
    mode: 'camera-native',
    cameraMicAuthorized: false,
    speakerVolumePct: 65,
  };
}

/**
 * Pure cross-platform projection turning a Haus/HA `Snapshot` + `Preferences` into
 * physical media devices, deduplicated Now Playing sessions, Intercom endpoints,
 * Hub receiver settings, and Camera Talkback destination options.
 */
export function projectUniversalMediaFromSnapshot(
  snapshot: Pick<Snapshot, 'states' | 'areas' | 'devices' | 'entities' | 'config'>,
  preferences: Pick<
    Preferences,
    'mediaGroups' | 'mediaReceivers' | 'mediaDeviceProfiles' | 'cameraTalkbackTargets' | 'hiddenApp'
  >,
  options: ProjectUniversalMediaOptions = {},
): UniversalMediaProjection {
  const now = options.now ?? Date.now();
  const homeId = options.homeId ?? 'home-local';
  const hubId = options.hubId ?? 'hub-primary';
  const hubName =
    options.hubName?.trim() ||
    preferences.mediaReceivers?.[hubId]?.friendlyName ||
    (snapshot.config.location_name ? `${snapshot.config.location_name} Hub` : 'Haus Hub');

  const hiddenSet = new Set(preferences.hiddenApp ?? []);
  const areaById = new Map(snapshot.areas.map((a) => [a.area_id, a.name]));
  const deviceById = new Map(snapshot.devices.map((d) => [d.id, d]));
  const entityById = new Map(snapshot.entities.map((e) => [e.entity_id, e]));

  const existingEntities: ExistingHomeMediaEntity[] = [];
  const volumesByEntityId = new Map<string, number>();

  for (const state of snapshot.states) {
    if (hiddenSet.has(state.entity_id)) continue;
    const isMediaPlayer = state.entity_id.startsWith('media_player.');
    const isCamera = state.entity_id.startsWith('camera.');
    if (!isMediaPlayer && !isCamera) continue;

    const reg = entityById.get(state.entity_id);
    if (reg?.disabled_by) continue;
    const dev = reg?.device_id ? deviceById.get(reg.device_id) : undefined;
    const roomId = reg?.area_id ?? dev?.area_id ?? undefined;
    const roomName = roomId ? areaById.get(roomId) : undefined;
    const friendly =
      reg?.name ??
      dev?.name_by_user ??
      (typeof state.attributes.friendly_name === 'string' && state.attributes.friendly_name.trim()
        ? state.attributes.friendly_name.trim()
        : undefined) ??
      dev?.name ??
      state.entity_id;

    if (
      isMediaPlayer &&
      typeof state.attributes.volume_level === 'number' &&
      Number.isFinite(state.attributes.volume_level)
    ) {
      volumesByEntityId.set(
        state.entity_id,
        Math.round(Math.max(0, Math.min(1, state.attributes.volume_level)) * 100),
      );
    }

    existingEntities.push({
      entityId: state.entity_id,
      ...(reg?.haus_id ? { hausId: reg.haus_id } : dev?.haus_id ? { hausId: dev.haus_id } : {}),
      ...(dev?.id ? { deviceId: dev.id } : {}),
      name: friendly,
      ...(roomId ? { roomId } : {}),
      ...(roomName ? { roomName } : {}),
      ...(dev?.manufacturer ? { manufacturer: dev.manufacturer } : {}),
      ...(dev?.model ? { model: dev.model } : {}),
      ...(reg?.platform ? { platform: reg.platform } : {}),
      available: state.state !== 'unavailable',
      isCamera,
      supportsTalkback: isCamera,
      ...extractDeviceIdentifiers(dev, reg),
    });
  }

  const receiverConfig = buildDefaultHubReceiverConfig(
    hubId,
    hubName,
    preferences.mediaReceivers?.[hubId],
  );

  const hubObservation: MediaDiscoveryObservation = {
    observationId: `hub-self:${hubId}`,
    observerKind: 'hub',
    observerId: hubId,
    homeId,
    networkId: `${homeId}:lan`,
    protocol: 'haus-native',
    serviceType: '_haus-media._tcp.local.',
    endpointStableId: `haus-hub:${hubId}`,
    displayName: receiverConfig.friendlyName,
    host: '127.0.0.1',
    addresses: ['127.0.0.1'],
    port: 46900,
    manufacturer: 'Haus',
    model: 'Haus Hub Receiver',
    serialNumber: `haus-hub-${hubId}`,
    observedAt: now,
    ttlMs: 3_600_000,
    expiresAt: now + 3_600_000,
    reachable: true,
  };

  const reconciledDevices = reconcileMediaInventory({
    homeId,
    existingEntities,
    observations: [
      ...(receiverConfig.enabled ? [hubObservation] : []),
      ...(options.observations ?? []),
    ],
    ...(options.manualRules ? { manualRules: options.manualRules } : {}),
    ...(options.protocolOverrides ? { protocolOverrides: options.protocolOverrides } : {}),
    now,
  });

  // Expose individual configured Hub physical audio outputs (e.g., multiple USB DACs) as
  // addressable speakers when more than one output is configured or explicitly named.
  const configuredOutputs = resolveReceiverPhysicalOutputs(receiverConfig);
  const physicalHubDevices: PhysicalMediaDevice[] =
    receiverConfig.physicalOutputs && configuredOutputs.length > 0
      ? configuredOutputs.map((slot, index) => {
          const id = `hub-output:${hubId}:${index}`;
          const maxCh =
            slot.channelMode === 'mono'
              ? 1
              : slot.channelMode === 'multichannel'
                ? Math.max(4, slot.assignedRoles.length)
                : Math.max(2, slot.assignedRoles.length);
          return {
            id,
            homeId,
            scope: 'home-existing',
            name: slot.label ?? `${receiverConfig.friendlyName} · Output ${index + 1}`,
            ...(receiverConfig.roomId
              ? { roomId: receiverConfig.roomId, roomName: areaById.get(receiverConfig.roomId) }
              : {}),
            category: 'speaker',
            manufacturer: 'Haus Hub',
            model: `Physical Audio Output (${slot.assignedRoles.join('+')})`,
            hubId,
            entityIds: [],
            preferredProtocol: 'physical',
            endpoints: [
              {
                endpointId: `${id}:physical`,
                physicalDeviceId: id,
                protocol: 'physical',
                displayName: slot.label ?? slot.id,
                scope: 'home-existing',
                addresses: ['127.0.0.1'],
                port: 0,
                discoveringHubIds: [hubId],
                clientObserverIds: [],
                networkIds: [`${homeId}:lan`],
                reachable: true,
                lastSeenAt: now,
                expiresAt: now + 3_600_000,
                maxChannels: maxCh,
                trustClassification: 'production',
                audioSinkSelector: slot.id,
                metadata: { deviceSelector: slot.id },
              },
            ],
            evidence: [],
            conflicts: [],
            available: true,
            supportsMicrophone: false,
            supportsSpeaker: true,
            supportsVideo: false,
          };
        })
      : [];

  const devices = [...reconciledDevices, ...physicalHubDevices];

  const deviceVolumesPct: Record<string, number> = {};
  const deviceByEntityId = new Map<string, PhysicalMediaDevice>();
  for (const dev of devices) {
    for (const eid of dev.entityIds) {
      deviceByEntityId.set(eid, dev);
      const vol = volumesByEntityId.get(eid);
      if (vol !== undefined && deviceVolumesPct[dev.id] === undefined) {
        deviceVolumesPct[dev.id] = vol;
      }
    }
    if (deviceVolumesPct[dev.id] === undefined && dev.category === 'hub') {
      deviceVolumesPct[dev.id] = receiverConfig.defaultVolumePct;
    }
  }

  const haProjections: UnifiedNowPlayingSession[] = [];
  for (const state of snapshot.states) {
    if (!state.entity_id.startsWith('media_player.')) continue;
    const dev = deviceByEntityId.get(state.entity_id);
    if (!dev) continue;
    const supportedFeatures =
      typeof state.attributes.supported_features === 'number'
        ? state.attributes.supported_features
        : 0;
    const projected = projectHaMediaPlayerToNowPlaying({
      entityId: state.entity_id,
      physicalDeviceId: dev.id,
      deviceName: dev.name,
      ...(dev.roomId ? { roomId: dev.roomId } : {}),
      ...(dev.roomName ? { roomName: dev.roomName } : {}),
      state: state.state,
      supportedFeatures,
      attributes: state.attributes,
    });
    if (projected) haProjections.push(projected);
  }

  const nowPlayingSessions = reconcileNowPlayingSessions(options.hausSessions ?? [], haProjections);
  const savedGroups = Object.values(preferences.mediaGroups ?? {});

  const intercomEndpoints: IntercomEndpointDescriptor[] = [
    {
      id: `hub:${hubId}`,
      name: receiverConfig.friendlyName,
      kind: 'hub',
      hubId,
      ...(receiverConfig.roomId
        ? { roomId: receiverConfig.roomId, roomName: areaById.get(receiverConfig.roomId) }
        : {}),
      hasSpeaker: receiverConfig.enabled,
      hasMicrophone: true,
      hasEchoReference: true,
      supportsTwoWay: true,
      available: true,
      incomingPolicy: 'auto-accept-announce',
    },
  ];

  const speakerRooms = new Map<string, { name: string; available: boolean }>();
  for (const dev of devices) {
    if (!dev.supportsSpeaker || !dev.roomId || !dev.roomName || dev.scope === 'client-local') {
      continue;
    }
    const prev = speakerRooms.get(dev.roomId);
    speakerRooms.set(dev.roomId, {
      name: dev.roomName,
      available: Boolean(prev?.available || dev.available),
    });
  }
  for (const [rId, info] of speakerRooms) {
    intercomEndpoints.push({
      id: `room:${rId}`,
      name: info.name,
      kind: 'room',
      roomId: rId,
      roomName: info.name,
      hasSpeaker: true,
      hasMicrophone: false,
      hasEchoReference: false,
      supportsTwoWay: false,
      available: info.available,
      incomingPolicy: 'auto-accept-announce',
    });
  }

  for (const group of savedGroups) {
    intercomEndpoints.push({
      id: `group:${group.id}`,
      name: group.name,
      kind: 'group',
      hasSpeaker: true,
      hasMicrophone: false,
      hasEchoReference: false,
      supportsTwoWay: false,
      available: group.members.length > 0,
      incomingPolicy: 'auto-accept-announce',
    });
  }

  for (const dev of devices) {
    if (!dev.cameraEntityId) continue;
    const tb = resolveCameraTalkbackDestination(dev.cameraEntityId, preferences);
    intercomEndpoints.push({
      id: `camera:${dev.cameraEntityId}`,
      name: dev.name,
      kind: 'camera',
      cameraEntityId: dev.cameraEntityId,
      ...(dev.roomId ? { roomId: dev.roomId } : {}),
      ...(dev.roomName ? { roomName: dev.roomName } : {}),
      hasSpeaker: true,
      hasMicrophone: tb.cameraMicAuthorized,
      hasEchoReference: tb.mode === 'haus-hub',
      supportsTwoWay: tb.cameraMicAuthorized,
      available: dev.available,
      incomingPolicy: 'ring-before-talk',
    });
  }

  const talkbackHubOptions = [
    { value: hubId, label: receiverConfig.friendlyName },
    ...Object.values(preferences.mediaReceivers ?? {})
      .filter((r) => r.hubId !== hubId)
      .map((r) => ({ value: r.hubId, label: r.friendlyName })),
  ];

  const talkbackSpeakerOptions = devices
    .filter((d) => d.supportsSpeaker && !d.cameraEntityId && d.scope !== 'client-local')
    .map((d) => ({
      value: d.id,
      label: `${d.name}${d.roomName ? ` (${d.roomName})` : ''}`,
    }));

  return {
    devices,
    nowPlayingSessions,
    savedGroups,
    deviceProfiles: preferences.mediaDeviceProfiles ?? {},
    intercomEndpoints,
    receiverConfig,
    deviceVolumesPct,
    talkbackHubOptions,
    talkbackSpeakerOptions,
  };
}

export type SessionControlCommand =
  'play-pause' | 'next' | 'previous' | 'stop' | 'volume' | 'mute' | 'seek';

export function buildMediaSessionAction(
  snapshot: Pick<Snapshot, 'states'>,
  session: UnifiedNowPlayingSession,
  command: SessionControlCommand,
  value?: number | boolean,
): HausAction | undefined {
  if (!session.primaryEntityId) return undefined;
  const entity = snapshot.states.find((s) => s.entity_id === session.primaryEntityId);
  if (!entity) return undefined;
  switch (command) {
    case 'play-pause':
      return buildAction(entity, 'play-pause');
    case 'next':
      return buildAction(entity, 'media-next');
    case 'previous':
      return buildAction(entity, 'media-previous');
    case 'stop':
      return buildAction(entity, 'media-stop');
    case 'volume':
      return typeof value === 'number' ? buildAction(entity, 'volume', value) : undefined;
    case 'mute':
      return typeof value === 'boolean' ? buildAction(entity, 'media-mute', value) : undefined;
    case 'seek':
      return typeof value === 'number' ? buildAction(entity, 'media-seek', value) : undefined;
  }
}
