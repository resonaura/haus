/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type MediaProtocolId =
  | 'haus-native'
  | 'airplay1'
  | 'airplay2'
  | 'cast'
  | 'fcast'
  | 'dlna'
  | 'physical'
  | 'bluetooth'
  | 'sonos'
  | 'camera-talkback';

export type MediaCodecId =
  | 'pcm-f32le'
  | 'pcm-s24le'
  | 'pcm-s16le'
  | 'flac'
  | 'alac'
  | 'opus'
  | 'aac'
  | 'mp3'
  | 'vorbis'
  | 'ac3'
  | 'eac3'
  | 'dts'
  | 'pcmu'
  | 'pcma';

export type DeviceChannelMode = 'auto' | 'mono' | 'stereo' | 'multichannel';

export type SampleFormatId = 'f32le' | 's32le' | 's24le' | 's16le';

export type SpeakerRole =
  'MONO' | 'FL' | 'FR' | 'FC' | 'LFE' | 'SL' | 'SR' | 'BL' | 'BR' | 'TFL' | 'TFR' | 'TRL' | 'TRR';

export type ChannelLayoutId =
  | 'mono'
  | '2.0'
  | '2.1'
  | '3.1'
  | '4.0'
  | '5.1'
  | '7.1'
  | '5.1.2'
  | '5.1.4'
  | '7.1.2'
  | '7.1.4'
  | 'custom';

export const CHANNEL_LAYOUT_ROLES: Readonly<
  Record<Exclude<ChannelLayoutId, 'custom'>, readonly SpeakerRole[]>
> = {
  mono: ['MONO'],
  '2.0': ['FL', 'FR'],
  '2.1': ['FL', 'FR', 'LFE'],
  '3.1': ['FL', 'FR', 'FC', 'LFE'],
  '4.0': ['FL', 'FR', 'SL', 'SR'],
  '5.1': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'],
  '7.1': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'BL', 'BR'],
  '5.1.2': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'TFL', 'TFR'],
  '5.1.4': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'TFL', 'TFR', 'TRL', 'TRR'],
  '7.1.2': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'BL', 'BR', 'TFL', 'TFR'],
  '7.1.4': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'BL', 'BR', 'TFL', 'TFR', 'TRL', 'TRR'],
};

export type ProtocolTrustClassification =
  'production' | 'open-interoperability' | 'experimental-dev-cert' | 'platform-restricted';

export type PlatformVerificationStatus =
  | 'planned'
  | 'investigated'
  | 'implemented'
  | 'builds-successfully'
  | 'tested-in-fixture'
  | 'tested-in-vm'
  | 'tested-on-hardware'
  | 'experimental'
  | 'platform-restricted'
  | 'production-ready';

export type DiscoveryScope = 'home-existing' | 'home-new' | 'client-local' | 'remote-authorized';

export type BridgeKind = 'starling' | 'homebridge' | 'airconnect' | 'matter-bridge' | 'ha-bridge';

export interface BridgeProvenance {
  readonly kind: BridgeKind;
  readonly bridgeDeviceId?: string;
  readonly bridgeName?: string;
  readonly bridgeHost?: string;
  readonly bridgeMac?: string;
  readonly virtualEndpointId: string;
  readonly targetManufacturer?: string;
  readonly targetModel?: string;
}

export interface MediaDiscoveryObservation {
  readonly observationId: string;
  readonly observerKind: 'hub' | 'client';
  readonly observerId: string;
  readonly homeId?: string;
  readonly networkId: string;
  readonly interfaceName?: string;
  readonly protocol: MediaProtocolId;
  readonly serviceType?: string;
  readonly endpointStableId: string;
  readonly displayName: string;
  readonly host: string;
  readonly addresses: readonly string[];
  readonly port: number;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly hardwareMac?: string;
  readonly castUuid?: string;
  readonly airplayDeviceId?: string;
  readonly airplayPublicIdentity?: string;
  readonly upnpUdn?: string;
  readonly serialNumber?: string;
  readonly haEntityId?: string;
  readonly haDeviceId?: string;
  readonly bridge?: BridgeProvenance;
  readonly txt?: Readonly<Record<string, string>>;
  readonly observedAt: number;
  readonly ttlMs: number;
  readonly expiresAt: number;
  readonly reachable: boolean;
}

export interface MediaProtocolEndpoint {
  readonly endpointId: string;
  readonly physicalDeviceId: string;
  readonly protocol: MediaProtocolId;
  readonly displayName: string;
  readonly scope: DiscoveryScope;
  readonly addresses: readonly string[];
  readonly port: number;
  readonly discoveringHubIds: readonly string[];
  readonly clientObserverIds: readonly string[];
  readonly networkIds: readonly string[];
  readonly reachable: boolean;
  readonly lastSeenAt: number;
  readonly expiresAt: number;
  readonly bridge?: BridgeProvenance;
  readonly supportedCodecs?: readonly MediaCodecId[];
  readonly supportedSampleRates?: readonly number[];
  readonly maxChannels?: number;
  readonly paired?: boolean;
  readonly requiresPin?: boolean;
  readonly trustClassification: ProtocolTrustClassification;
  /** Resolved OS audio output selector (CoreAudio UID, PipeWire node.name, WASAPI device ID) — never a raw BT MAC. */
  readonly audioSinkSelector?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

export type ReconciliationEvidenceKind =
  | 'manual-link'
  | 'registry-device-id'
  | 'ha-entity-id'
  | 'cast-uuid'
  | 'airplay-device-id'
  | 'upnp-udn'
  | 'verified-mac'
  | 'serial-number'
  | 'starling-virtual-map';

export interface ReconciliationEvidence {
  readonly kind: ReconciliationEvidenceKind;
  readonly value: string;
  readonly confidence: number;
  readonly sourceEndpointId: string;
}

export type MediaDeviceCategory =
  | 'speaker'
  | 'receiver'
  | 'tv'
  | 'soundbar'
  | 'display'
  | 'hub'
  | 'computer'
  | 'mobile'
  | 'camera'
  | 'subwoofer'
  | 'headphones'
  | 'generic';

export interface PhysicalMediaDevice {
  readonly id: string;
  readonly homeId?: string;
  readonly scope: DiscoveryScope;
  readonly name: string;
  readonly roomId?: string;
  readonly roomName?: string;
  readonly category: MediaDeviceCategory;
  readonly manufacturer?: string;
  readonly model?: string;
  readonly icon?: string;
  readonly haDeviceId?: string;
  readonly primaryEntityId?: string;
  readonly entityIds: readonly string[];
  readonly cameraEntityId?: string;
  readonly hubId?: string;
  readonly endpoints: readonly MediaProtocolEndpoint[];
  readonly preferredProtocol?: MediaProtocolId;
  readonly protocolOverride?: MediaProtocolId;
  readonly evidence: readonly ReconciliationEvidence[];
  readonly conflicts: readonly string[];
  readonly available: boolean;
  readonly supportsMicrophone: boolean;
  readonly supportsSpeaker: boolean;
  readonly supportsVideo: boolean;
}
