/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type IntercomMode =
  'announce' | 'push-to-talk' | 'two-way-half-duplex' | 'two-way-full-duplex';

export type IntercomSessionState =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'speaking'
  | 'receiving'
  | 'muted'
  | 'disconnected'
  | 'unavailable';

export interface IntercomEndpointDescriptor {
  readonly id: string;
  readonly name: string;
  readonly kind: 'hub' | 'room' | 'group' | 'camera' | 'client';
  readonly roomId?: string;
  readonly roomName?: string;
  readonly hubId?: string;
  readonly cameraEntityId?: string;
  readonly hasSpeaker: boolean;
  readonly hasMicrophone: boolean;
  readonly hasEchoReference: boolean;
  readonly supportsTwoWay: boolean;
  readonly available: boolean;
  readonly incomingPolicy: 'auto-accept-announce' | 'ring-before-talk' | 'do-not-disturb';
}

/**
 * Alternative camera talkback destination configuration (Section 23.4).
 * Redirecting talkback output to a nearby Haus Hub or speaker NEVER implicitly opens or redirects the camera microphone.
 */
export type CameraTalkbackDestinationMode =
  'camera-native' | 'haus-hub' | 'media-endpoint' | 'combined-camera-and-hub';

export interface CameraTalkbackDestinationConfig {
  readonly cameraEntityId: string;
  readonly mode: CameraTalkbackDestinationMode;
  readonly targetHubId?: string;
  readonly targetDeviceId?: string;
  readonly cameraMicAuthorized: boolean;
  readonly speakerVolumePct: number;
}

export interface ResolvedTalkbackTargets {
  readonly useCameraNativeSpeaker: boolean;
  readonly externalDeviceIds: readonly string[];
  readonly externalHubIds: readonly string[];
  readonly cameraMicrophoneAllowed: boolean;
  readonly valid: boolean;
  readonly error?: string;
}

export function resolveCameraTalkbackRouting(
  config: CameraTalkbackDestinationConfig,
  cameraSupportsNativeTalkback: boolean,
): ResolvedTalkbackTargets {
  switch (config.mode) {
    case 'camera-native':
      if (!cameraSupportsNativeTalkback) {
        return {
          useCameraNativeSpeaker: false,
          externalDeviceIds: [],
          externalHubIds: [],
          cameraMicrophoneAllowed: config.cameraMicAuthorized,
          valid: false,
          error: 'camera_native_talkback_unsupported',
        };
      }
      return {
        useCameraNativeSpeaker: true,
        externalDeviceIds: [],
        externalHubIds: [],
        cameraMicrophoneAllowed: config.cameraMicAuthorized,
        valid: true,
      };

    case 'haus-hub':
      if (!config.targetHubId) {
        return {
          useCameraNativeSpeaker: false,
          externalDeviceIds: [],
          externalHubIds: [],
          cameraMicrophoneAllowed: config.cameraMicAuthorized,
          valid: false,
          error: 'missing_target_hub_id',
        };
      }
      return {
        useCameraNativeSpeaker: false,
        externalDeviceIds: [],
        externalHubIds: [config.targetHubId],
        cameraMicrophoneAllowed: config.cameraMicAuthorized,
        valid: true,
      };

    case 'media-endpoint':
      if (!config.targetDeviceId) {
        return {
          useCameraNativeSpeaker: false,
          externalDeviceIds: [],
          externalHubIds: [],
          cameraMicrophoneAllowed: config.cameraMicAuthorized,
          valid: false,
          error: 'missing_target_device_id',
        };
      }
      return {
        useCameraNativeSpeaker: false,
        externalDeviceIds: [config.targetDeviceId],
        externalHubIds: [],
        cameraMicrophoneAllowed: config.cameraMicAuthorized,
        valid: true,
      };

    case 'combined-camera-and-hub': {
      const hubs = config.targetHubId ? [config.targetHubId] : [];
      const devs = config.targetDeviceId ? [config.targetDeviceId] : [];
      if (!cameraSupportsNativeTalkback && hubs.length === 0 && devs.length === 0) {
        return {
          useCameraNativeSpeaker: false,
          externalDeviceIds: [],
          externalHubIds: [],
          cameraMicrophoneAllowed: config.cameraMicAuthorized,
          valid: false,
          error: 'no_available_combined_talkback_targets',
        };
      }
      return {
        useCameraNativeSpeaker: cameraSupportsNativeTalkback,
        externalDeviceIds: devs,
        externalHubIds: hubs,
        cameraMicrophoneAllowed: config.cameraMicAuthorized,
        valid: true,
      };
    }
  }
}

/**
 * Evaluates whether effective Acoustic Echo Cancellation (AEC) can run on an Intercom endpoint.
 * Never claims full-duplex AEC when the rendered speaker reference signal is external/unavailable;
 * automatically falls back to half-duplex / push-to-talk gating in that topology.
 */
export function evaluateIntercomDuplexCapability(endpoint: IntercomEndpointDescriptor): {
  readonly canAnnounce: boolean;
  readonly canHalfDuplex: boolean;
  readonly canFullDuplexWithAec: boolean;
  readonly reason: string;
} {
  if (!endpoint.available || !endpoint.hasSpeaker) {
    return {
      canAnnounce: false,
      canHalfDuplex: false,
      canFullDuplexWithAec: false,
      reason: 'speaker_unavailable',
    };
  }
  if (!endpoint.hasMicrophone) {
    return {
      canAnnounce: true,
      canHalfDuplex: false,
      canFullDuplexWithAec: false,
      reason: 'announcement_only_no_microphone',
    };
  }
  if (!endpoint.hasEchoReference) {
    return {
      canAnnounce: true,
      canHalfDuplex: true,
      canFullDuplexWithAec: false,
      reason: 'reference_signal_unavailable_half_duplex_only',
    };
  }
  return {
    canAnnounce: true,
    canHalfDuplex: true,
    canFullDuplexWithAec: endpoint.supportsTwoWay,
    reason: 'local_speaker_reference_available_for_aec',
  };
}

/**
 * Push-to-talk safety watchdog: prevents a stuck live microphone if the client window
 * loses focus, misses heartbeats, disconnects, or exceeds the maximum continuous transmit duration.
 */
export class PushToTalkWatchdog {
  private active = false;
  private startedAtMs = 0;
  private lastHeartbeatMs = 0;
  private readonly maxTransmitMs: number;
  private readonly heartbeatTimeoutMs: number;

  constructor(options?: { readonly maxTransmitMs?: number; readonly heartbeatTimeoutMs?: number }) {
    this.maxTransmitMs = options?.maxTransmitMs ?? 60_000;
    this.heartbeatTimeoutMs = options?.heartbeatTimeoutMs ?? 2_500;
  }

  engage(nowMs: number): void {
    this.active = true;
    this.startedAtMs = nowMs;
    this.lastHeartbeatMs = nowMs;
  }

  heartbeat(nowMs: number): void {
    if (this.active) this.lastHeartbeatMs = nowMs;
  }

  release(): void {
    this.active = false;
  }

  onFocusLost(): boolean {
    if (!this.active) return false;
    this.active = false;
    return true;
  }

  onDisconnected(): boolean {
    if (!this.active) return false;
    this.active = false;
    return true;
  }

  check(nowMs: number): { readonly transmitting: boolean; readonly autoReleasedReason?: string } {
    if (!this.active) return { transmitting: false };
    if (nowMs - this.startedAtMs >= this.maxTransmitMs) {
      this.active = false;
      return { transmitting: false, autoReleasedReason: 'max_transmit_duration_exceeded' };
    }
    if (nowMs - this.lastHeartbeatMs >= this.heartbeatTimeoutMs) {
      this.active = false;
      return { transmitting: false, autoReleasedReason: 'ptt_heartbeat_timeout' };
    }
    return { transmitting: true };
  }
}
