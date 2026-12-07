/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  CHANNEL_LAYOUT_ROLES,
  type ChannelLayoutId,
  type DeviceChannelMode,
  type MediaCodecId,
  type MediaProtocolId,
  type SpeakerRole,
} from './types.js';

/**
 * AirPlay receiver category exposed in `_airplay._tcp` `model` & feature flags.
 * Apple clients map predefined model classes to system picker glyphs—never arbitrary custom PNGs.
 */
export type AirPlayReceiverCategory = 'speaker' | 'receiver' | 'tv' | 'soundbar' | 'generic';

export interface AirPlayCategoryMetadata {
  readonly category: AirPlayReceiverCategory;
  readonly label: string;
  readonly advertisedModelToken: string;
  readonly applePickerGlyphBehavior: string;
}

export const AIRPLAY_RECEIVER_CATEGORIES: Readonly<
  Record<AirPlayReceiverCategory, AirPlayCategoryMetadata>
> = {
  speaker: {
    category: 'speaker',
    label: 'Speaker',
    advertisedModelToken: 'HausSpeaker1,1',
    applePickerGlyphBehavior: 'Displays speaker icon in iOS/macOS AirPlay picker and Apple Home.',
  },
  receiver: {
    category: 'receiver',
    label: 'Audio Receiver',
    advertisedModelToken: 'HausAVR1,1',
    applePickerGlyphBehavior: 'Displays AV receiver / Hi-Fi glyph in AirPlay picker.',
  },
  tv: {
    category: 'tv',
    label: 'Television',
    advertisedModelToken: 'HausDisplay1,1',
    applePickerGlyphBehavior: 'Displays TV/display glyph when video reception is enabled.',
  },
  soundbar: {
    category: 'soundbar',
    label: 'Soundbar',
    advertisedModelToken: 'HausSoundbar1,1',
    applePickerGlyphBehavior: 'Displays speaker/soundbar glyph in AirPlay picker.',
  },
  generic: {
    category: 'generic',
    label: 'Generic Audio Output',
    advertisedModelToken: 'ShairportSync',
    applePickerGlyphBehavior: 'Displays standard AirPlay audio output icon.',
  },
};

export type SessionArbitrationPolicy =
  | 'replace'
  | 'reject-when-busy'
  | 'ask'
  | 'mix'
  | 'prioritize-announcements'
  | 'prioritize-intercom';

export type InterruptionBehavior = 'duck' | 'pause' | 'replace' | 'mix';

export type ReceiverAccessPolicy =
  'disabled' | 'home-members' | 'paired-devices' | 'pin-protected' | 'same-network-authenticated';

export interface HubPhysicalOutputSlot {
  readonly id: string;
  readonly label?: string;
  readonly enabled: boolean;
  readonly channelMode: DeviceChannelMode;
  readonly assignedRoles: readonly SpeakerRole[];
  readonly delayOffsetMs: number;
  readonly gainTrimDb: number;
}

export interface HubMediaReceiverConfig {
  readonly hubId: string;
  readonly enabled: boolean;
  readonly friendlyName: string;
  readonly roomId?: string;
  readonly hausIcon: string;
  readonly airplayCategory: AirPlayReceiverCategory;
  readonly physicalOutputDeviceId: string;
  readonly physicalOutputs?: readonly HubPhysicalOutputSlot[];
  readonly outputLayout?: ChannelLayoutId;
  readonly acceptedCodecs?: readonly MediaCodecId[];
  readonly targetGroupId?: string;
  readonly physicalInputDeviceId?: string;
  readonly defaultVolumePct: number;
  readonly maxVolumePct: number;
  readonly accessPolicy: ReceiverAccessPolicy;
  readonly enabledProtocols: readonly MediaProtocolId[];
  readonly arbitrationPolicy: SessionArbitrationPolicy;
  readonly intercomInterruptionBehavior: InterruptionBehavior;
  readonly duckingAttenuationDb: number;
  readonly appleHomeEnabled: boolean;
}

export const DEFAULT_HUB_RECEIVER_CODECS: readonly MediaCodecId[] = [
  'pcm-f32le',
  'pcm-s24le',
  'pcm-s16le',
  'alac',
  'flac',
  'opus',
  'aac',
  'mp3',
  'ac3',
  'eac3',
];

/**
 * Resolves the effective list of enabled physical audio outputs for a Hub receiver.
 * Preserves 100% compatibility with single-output configs (`physicalOutputDeviceId`).
 */
export function resolveReceiverPhysicalOutputs(
  config: Pick<HubMediaReceiverConfig, 'physicalOutputDeviceId' | 'physicalOutputs'>,
): readonly HubPhysicalOutputSlot[] {
  const configured = (config.physicalOutputs ?? []).filter(
    (slot) => slot.enabled && slot.id.trim().length > 0 && slot.id !== 'disabled',
  );
  if (configured.length > 0) return configured;
  const primary = config.physicalOutputDeviceId?.trim();
  if (!primary || primary === 'disabled') return [];
  return [
    {
      id: primary,
      enabled: true,
      channelMode: 'auto',
      assignedRoles: ['FL', 'FR'],
      delayOffsetMs: 0,
      gainTrimDb: 0,
    },
  ];
}

/**
 * Resolves the target decoded channel count for a Hub receiver based on its configured
 * surround layout and enabled physical output slots (e.g., 4 for two stereo DACs -> 4.0).
 */
export function resolveReceiverTargetChannels(
  config: Pick<
    HubMediaReceiverConfig,
    'outputLayout' | 'physicalOutputs' | 'physicalOutputDeviceId'
  >,
): number {
  if (config.outputLayout && config.outputLayout !== 'custom') {
    return CHANNEL_LAYOUT_ROLES[config.outputLayout].length;
  }
  const slots = resolveReceiverPhysicalOutputs(config);
  const distinctRoles = new Set<SpeakerRole>();
  for (const s of slots) {
    for (const r of s.assignedRoles) distinctRoles.add(r);
  }
  if (distinctRoles.size >= 4) return Math.min(8, distinctRoles.size);
  if (slots.length >= 2) return Math.min(8, slots.length * 2);
  if (slots.length === 1 && slots[0]?.channelMode === 'mono') return 1;
  return 2;
}

export type IncomingSessionPriority =
  'background' | 'music' | 'announcement' | 'intercom' | 'emergency';

export interface ActiveReceiverSessionSnapshot {
  readonly sessionId: string;
  readonly ownerUserId?: string;
  readonly priority: IncomingSessionPriority;
  readonly protocol: MediaProtocolId;
  readonly state: 'playing' | 'paused';
  readonly volumePct: number;
  readonly stateRevision: number;
}

export interface InterruptionRestoreTicket {
  readonly interruptedSessionId: string;
  readonly wasPlaying: boolean;
  readonly priorVolumePct: number;
  readonly actionTaken: 'ducked' | 'paused' | 'stopped';
  readonly snapshotRevision: number;
}

export type ArbitrationDecision =
  | {
      readonly action: 'accept-replace';
      readonly restoreTicket?: InterruptionRestoreTicket;
    }
  | {
      readonly action: 'accept-duck';
      readonly attenuatedVolumePct: number;
      readonly restoreTicket: InterruptionRestoreTicket;
    }
  | {
      readonly action: 'accept-pause-current';
      readonly restoreTicket: InterruptionRestoreTicket;
    }
  | {
      readonly action: 'accept-mix';
    }
  | {
      readonly action: 'prompt-user';
      readonly reason: string;
    }
  | {
      readonly action: 'reject';
      readonly reason: string;
    };

export function arbitrateReceiverSession(input: {
  readonly config: Pick<
    HubMediaReceiverConfig,
    'arbitrationPolicy' | 'intercomInterruptionBehavior' | 'duckingAttenuationDb'
  >;
  readonly current?: ActiveReceiverSessionSnapshot;
  readonly incomingPriority: IncomingSessionPriority;
}): ArbitrationDecision {
  const current = input.current;
  if (!current) {
    return { action: 'accept-replace' };
  }

  // Emergency & Intercom preemption
  if (input.incomingPriority === 'emergency' || input.incomingPriority === 'intercom') {
    if (current.priority === 'emergency' && input.incomingPriority !== 'emergency') {
      return { action: 'reject', reason: 'emergency_session_active' };
    }
    const behavior = input.config.intercomInterruptionBehavior;
    if (behavior === 'duck') {
      const linearScale = Math.pow(10, -Math.abs(input.config.duckingAttenuationDb) / 20);
      const attenuatedVolumePct = Math.max(5, Math.round(current.volumePct * linearScale));
      return {
        action: 'accept-duck',
        attenuatedVolumePct,
        restoreTicket: {
          interruptedSessionId: current.sessionId,
          wasPlaying: current.state === 'playing',
          priorVolumePct: current.volumePct,
          actionTaken: 'ducked',
          snapshotRevision: current.stateRevision,
        },
      };
    }
    if (behavior === 'pause') {
      return {
        action: 'accept-pause-current',
        restoreTicket: {
          interruptedSessionId: current.sessionId,
          wasPlaying: current.state === 'playing',
          priorVolumePct: current.volumePct,
          actionTaken: 'paused',
          snapshotRevision: current.stateRevision,
        },
      };
    }
    if (behavior === 'mix') {
      return { action: 'accept-mix' };
    }
    return {
      action: 'accept-replace',
      restoreTicket: {
        interruptedSessionId: current.sessionId,
        wasPlaying: current.state === 'playing',
        priorVolumePct: current.volumePct,
        actionTaken: 'stopped',
        snapshotRevision: current.stateRevision,
      },
    };
  }

  if (input.incomingPriority === 'announcement') {
    if (current.priority === 'intercom' || current.priority === 'emergency') {
      return { action: 'reject', reason: 'higher_priority_communication_active' };
    }
    const linearScale = Math.pow(10, -Math.abs(input.config.duckingAttenuationDb) / 20);
    return {
      action: 'accept-duck',
      attenuatedVolumePct: Math.max(5, Math.round(current.volumePct * linearScale)),
      restoreTicket: {
        interruptedSessionId: current.sessionId,
        wasPlaying: current.state === 'playing',
        priorVolumePct: current.volumePct,
        actionTaken: 'ducked',
        snapshotRevision: current.stateRevision,
      },
    };
  }

  switch (input.config.arbitrationPolicy) {
    case 'reject-when-busy':
      return current.state === 'playing'
        ? { action: 'reject', reason: 'receiver_busy' }
        : { action: 'accept-replace' };
    case 'ask':
      return current.state === 'playing'
        ? { action: 'prompt-user', reason: 'confirm_replace_active_playback' }
        : { action: 'accept-replace' };
    case 'mix':
      return { action: 'accept-mix' };
    case 'replace':
    case 'prioritize-announcements':
    case 'prioritize-intercom':
    default:
      return { action: 'accept-replace' };
  }
}

/**
 * Determines how to restore an interrupted session when Intercom or an announcement finishes.
 * Never resumes playback unexpectedly if the user manually modified playback during the interruption.
 */
export function resolveInterruptionRestoration(
  ticket: InterruptionRestoreTicket,
  currentSessionAfterInterruption?: ActiveReceiverSessionSnapshot,
): {
  readonly shouldRestoreVolume: boolean;
  readonly targetVolumePct?: number;
  readonly shouldResumePlayback: boolean;
  readonly skippedReason?: string;
} {
  if (!currentSessionAfterInterruption) {
    return {
      shouldRestoreVolume: false,
      shouldResumePlayback: false,
      skippedReason: 'session_closed_during_interruption',
    };
  }
  if (currentSessionAfterInterruption.sessionId !== ticket.interruptedSessionId) {
    return {
      shouldRestoreVolume: false,
      shouldResumePlayback: false,
      skippedReason: 'user_switched_session_during_interruption',
    };
  }
  if (currentSessionAfterInterruption.stateRevision !== ticket.snapshotRevision) {
    return {
      shouldRestoreVolume: false,
      shouldResumePlayback: false,
      skippedReason: 'user_modified_playback_during_interruption',
    };
  }

  return {
    shouldRestoreVolume: ticket.actionTaken === 'ducked',
    ...(ticket.actionTaken === 'ducked' ? { targetVolumePct: ticket.priorVolumePct } : {}),
    shouldResumePlayback: ticket.actionTaken === 'paused' && ticket.wasPlaying,
  };
}
