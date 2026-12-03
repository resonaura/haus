/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CalibrationBluetoothProfile } from './latency.js';

export type BluetoothAudioRole =
  | 'a2dp-source'
  | 'a2dp-sink'
  | 'avrcp'
  | 'hfp'
  | 'hsp'
  | 'le-audio-bap'
  | 'auracast';

export type BluetoothCodecId =
  | 'sbc'
  | 'aac'
  | 'aptx'
  | 'aptx-hd'
  | 'aptx-ll'
  | 'aptx-adaptive'
  | 'ldac'
  | 'lc3'
  | 'cvsd'
  | 'msbc'
  | 'unknown';

export type BluetoothConnectionState =
  | 'disconnected'
  | 'discovering'
  | 'pairing'
  | 'connecting'
  | 'connected'
  | 'streaming'
  | 'error';

export interface BluetoothAdapterDescriptor {
  readonly adapterId: string;
  readonly hubId: string;
  readonly address: string;
  readonly alias: string;
  readonly powered: boolean;
  readonly discovering: boolean;
  readonly discoverable: boolean;
  readonly discoverableTimeoutSec: number;
  readonly supportsA2dpSource: boolean;
  readonly supportsA2dpSink: boolean;
  readonly supportsLeAudio: boolean;
  readonly activeStreamCount: number;
  readonly maxConcurrentStreams: number;
}

export interface BluetoothAudioDevice {
  readonly id: string;
  readonly address: string;
  readonly name: string;
  readonly alias?: string;
  readonly roomId?: string;
  readonly hubId: string;
  readonly adapterId: string;
  readonly paired: boolean;
  readonly trusted: boolean;
  readonly connected: boolean;
  readonly blocked: boolean;
  readonly rssi?: number;
  readonly batteryPct?: number;
  readonly activeProfile: CalibrationBluetoothProfile;
  readonly supportedRoles: readonly BluetoothAudioRole[];
  readonly negotiatedCodec: BluetoothCodecId;
  readonly sampleRate?: number;
  readonly channels?: number;
  /**
   * Protocol-reported transport delay in ms (e.g. BlueZ `MediaTransport1.Delay * 0.1`),
   * or `null` when unavailable. Never hardcoded to a constant guess.
   */
  readonly reportedDelayMs: number | null;
  readonly osLatencyIncludesBtDelay?: boolean;
  readonly audioSinkName?: string;
  readonly audioSourceName?: string;
  readonly state: BluetoothConnectionState;
  readonly lastSeenAt: number;
}

export interface BluetoothOwnershipLease {
  readonly deviceAddress: string;
  readonly ownerHubId: string;
  readonly ownerAdapterId: string;
  readonly leaseEpoch: number;
  readonly acquiredAtMs: number;
  readonly expiresAtMs: number;
  readonly reason: string;
}

export interface BluetoothAvrcpTrack {
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly durationMs?: number;
  readonly positionMs?: number;
  readonly playing: boolean;
}

export interface BluetoothReceiverState {
  readonly enabled: boolean;
  readonly hubId: string;
  readonly adapterId?: string;
  readonly discoverable: boolean;
  readonly discoverableExpiresAtMs?: number;
  readonly acceptOnlyTrusted: boolean;
  readonly connectedSourceAddress?: string;
  readonly connectedSourceName?: string;
  readonly activeRouteId?: string;
  readonly activeTargetDeviceIds: readonly string[];
  readonly avrcpTrack?: BluetoothAvrcpTrack;
  readonly feedbackGuardActive: boolean;
}

export interface BluetoothPlatformCapabilityRow {
  readonly platform: 'linux' | 'darwin' | 'win32' | 'android' | 'ios';
  readonly a2dpSource: 'native' | 'os-managed' | 'unsupported';
  readonly a2dpSink: 'native' | 'os-managed' | 'unsupported';
  readonly hfpHsp: 'native' | 'os-managed' | 'unsupported';
  readonly leAudioBap: 'metadata-and-os' | 'os-managed' | 'unsupported';
  readonly inAppPairing: 'full-dbus' | 'os-mediated' | 'os-settings-only';
  readonly transportDelayReporting: 'bluez-media-transport-0.1ms' | 'os-audio-api-only' | 'limited';
  readonly notes: string;
}

export function normalizeBluetoothAddress(address: string): string {
  const cleaned = address.trim().toUpperCase().replace(/[^0-9A-F]/g, '');
  if (cleaned.length !== 12) return address.trim().toUpperCase();
  return cleaned.match(/.{2}/g)!.join(':');
}

export function detectBluetoothProfileTransition(input: {
  readonly previousProfile: CalibrationBluetoothProfile;
  readonly nextProfile: CalibrationBluetoothProfile;
  readonly previousCodec: BluetoothCodecId;
  readonly nextCodec: BluetoothCodecId;
  readonly previousSampleRate?: number;
  readonly nextSampleRate?: number;
}): { readonly invalidated: boolean; readonly reasons: readonly string[] } {
  const reasons: string[] = [];
  if (input.previousProfile !== input.nextProfile) {
    reasons.push(`bt_profile_changed:${input.previousProfile}->${input.nextProfile}`);
  }
  if (
    input.previousCodec !== 'unknown' &&
    input.nextCodec !== 'unknown' &&
    input.previousCodec !== input.nextCodec
  ) {
    reasons.push(`bt_codec_changed:${input.previousCodec}->${input.nextCodec}`);
  }
  if (
    input.previousSampleRate &&
    input.nextSampleRate &&
    input.previousSampleRate !== input.nextSampleRate
  ) {
    reasons.push(`bt_sample_rate_changed:${input.previousSampleRate}->${input.nextSampleRate}`);
  }
  return { invalidated: reasons.length > 0, reasons };
}
