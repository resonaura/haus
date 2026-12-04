/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ClockDomainKind } from './clock.js';
import type { ChannelLayoutId, MediaProtocolId } from './types.js';

export type LatencyComponentKind =
  | 'source-capture'
  | 'virtual-driver-buffer'
  | 'ipc-ring-buffer'
  | 'pcm-framing'
  | 'encoder-algorithmic'
  | 'protocol-packetization'
  | 'network-rtt-one-way'
  | 'jitter-buffer'
  | 'receiver-prebuffer'
  | 'decoder-algorithmic'
  | 'dsp-pipeline'
  | 'resampler-group-delay'
  | 'os-audio-stack'
  | 'hardware-dac-output'
  | 'bluetooth-transport'
  | 'acoustic-propagation'
  | 'acoustic-end-to-end'
  | 'manual-offset';

export type LatencyProvenance = 'measured' | 'reported' | 'inferred' | 'manual' | 'unknown';

export type LatencyOverlapGroup =
  'none' | 'output-device-tail' | 'network-transport' | 'acoustic-room';

/**
 * Single latency observation for one physical/logical pipeline layer.
 * Unknown latency is represented explicitly with `valueMs: null` and `provenance: 'unknown'`
 * — never silently coerced to `0`.
 */
export interface LatencyObservation {
  readonly id: string;
  readonly endpointId: string;
  readonly component: LatencyComponentKind;
  readonly valueMs: number | null;
  readonly uncertaintyMs: number;
  readonly source: string;
  readonly provenance: LatencyProvenance;
  readonly clockDomain: ClockDomainKind;
  readonly observedAtMs: number;
  readonly validityMs: number;
  readonly sampleRate?: number;
  readonly format?: string;
  readonly transport?: MediaProtocolId;
  readonly routeId?: string;
  readonly overlapGroup?: LatencyOverlapGroup;
  readonly supersedesComponents?: readonly LatencyComponentKind[];
  /** True when OS audio timing (e.g. PipeWire/CoreAudio/WASAPI) already includes Bluetooth delay. */
  readonly alreadyIncludesBluetoothDelay?: boolean;
  /** True when an acoustic measurement already includes listener acoustic distance delay. */
  readonly alreadyIncludesAcousticDistance?: boolean;
}

/**
 * Explicit presentation stage timestamps to keep transport arrival distinct from OS and acoustic presentation.
 */
export interface PresentationStageTimestamps {
  readonly transportArrivalUs?: number;
  readonly frameAcceptedUs?: number;
  readonly decoderOutputUs?: number;
  readonly osPresentationUs?: number;
  readonly acousticPresentationUs?: number;
}

export type PlaybackModeId =
  'automatic' | 'synchronized-music' | 'cinema' | 'low-latency' | 'intercom' | 'bit-perfect';

export interface PlaybackModePolicy {
  readonly id: PlaybackModeId;
  readonly label: string;
  readonly description: string;
  readonly safetyHeadroomMs: number;
  readonly maxAcceptableGroupLatencyMs: number;
  readonly targetSkewToleranceMs: number;
  readonly allowAcousticCalibration: boolean;
  readonly allowManualLipSyncOffset: boolean;
  readonly allowCrossfadedDelayAdjustment: boolean;
  readonly requireBitPerfectCheck: boolean;
  readonly warnWhenUnavoidableLatencyMs?: number;
}

export const PLAYBACK_MODE_POLICIES: Readonly<Record<PlaybackModeId, PlaybackModePolicy>> = {
  automatic: {
    id: 'automatic',
    label: 'Automatic',
    description: 'Balances synchronization tightness and responsiveness for the active speakers.',
    safetyHeadroomMs: 35,
    maxAcceptableGroupLatencyMs: 2500,
    targetSkewToleranceMs: 3.0,
    allowAcousticCalibration: true,
    allowManualLipSyncOffset: true,
    allowCrossfadedDelayAdjustment: true,
    requireBitPerfectCheck: false,
  },
  'synchronized-music': {
    id: 'synchronized-music',
    label: 'Synchronized Music',
    description: 'Prioritizes tight multiroom and heterogeneous speaker alignment.',
    safetyHeadroomMs: 60,
    maxAcceptableGroupLatencyMs: 3500,
    targetSkewToleranceMs: 2.0,
    allowAcousticCalibration: true,
    allowManualLipSyncOffset: false,
    allowCrossfadedDelayAdjustment: true,
    requireBitPerfectCheck: false,
  },
  cinema: {
    id: 'cinema',
    label: 'Cinema',
    description: 'Keeps speaker alignment tight with lip-sync offset control for video playback.',
    safetyHeadroomMs: 25,
    maxAcceptableGroupLatencyMs: 300,
    targetSkewToleranceMs: 2.0,
    allowAcousticCalibration: true,
    allowManualLipSyncOffset: true,
    allowCrossfadedDelayAdjustment: true,
    requireBitPerfectCheck: false,
    warnWhenUnavoidableLatencyMs: 180,
  },
  'low-latency': {
    id: 'low-latency',
    label: 'Low Latency',
    description:
      'Minimizes buffering for interactive audio; warns when a speaker forces higher delay.',
    safetyHeadroomMs: 10,
    maxAcceptableGroupLatencyMs: 100,
    targetSkewToleranceMs: 3.5,
    allowAcousticCalibration: true,
    allowManualLipSyncOffset: false,
    allowCrossfadedDelayAdjustment: true,
    requireBitPerfectCheck: false,
    warnWhenUnavoidableLatencyMs: 60,
  },
  intercom: {
    id: 'intercom',
    label: 'Intercom',
    description: 'Uses an independent low-latency voice path optimized for speech intelligibility.',
    safetyHeadroomMs: 12,
    maxAcceptableGroupLatencyMs: 140,
    targetSkewToleranceMs: 15.0,
    allowAcousticCalibration: false,
    allowManualLipSyncOffset: false,
    allowCrossfadedDelayAdjustment: false,
    requireBitPerfectCheck: false,
  },
  'bit-perfect': {
    id: 'bit-perfect',
    label: 'Bit-Perfect',
    description: 'Bypasses DSP, mixing, and resampling when the destination hardware permits.',
    safetyHeadroomMs: 15,
    maxAcceptableGroupLatencyMs: 500,
    targetSkewToleranceMs: 1.5,
    allowAcousticCalibration: false,
    allowManualLipSyncOffset: false,
    allowCrossfadedDelayAdjustment: false,
    requireBitPerfectCheck: true,
  },
};

export interface BitPerfectEligibilityInput {
  readonly dspActive: boolean;
  readonly resamplingActive: boolean;
  readonly mixingActive: boolean;
  readonly softwareVolumeActive: boolean;
  readonly compensationDelayMs: number;
  readonly protocolSupportsLossless: boolean;
  readonly endpointCount: number;
}

export interface BitPerfectEligibilityResult {
  readonly eligible: boolean;
  /** True when integer-sample values are preserved (e.g. lossless integer-sample delay only, no EQ/resample/volume). */
  readonly sampleValuesPreserved: boolean;
  /** True only when the unmodified source bitstream passes through with zero delay or mixing. */
  readonly unmodifiedSourceBitstream: boolean;
  readonly reasons: readonly string[];
}

export interface LatencyBudgetReport {
  readonly compatible: boolean;
  readonly requiredGroupLatencyMs: number;
  readonly maxCompensationDelayMs: number;
  readonly maxAllowedGroupLatencyMs: number;
  readonly incompatibleEndpointIds: readonly string[];
  readonly suggestedExcludeIds: readonly string[];
  readonly canIncreaseBudget: boolean;
  readonly suggestedBudgetMs?: number;
  readonly reason?: string;
}

/**
 * Evaluates whether strict bit-perfect transport is genuinely possible for the active route.
 * Distinguishes sample-value preservation (pure lossless integer-sample delay) from strict
 * unmodified zero-delay source bitstream passthrough.
 */
export function evaluateBitPerfectEligibility(
  input: BitPerfectEligibilityInput,
): BitPerfectEligibilityResult {
  const sampleMutatingReasons: string[] = [];
  const timingReasons: string[] = [];
  if (!input.protocolSupportsLossless) {
    sampleMutatingReasons.push('Destination transport uses lossy encoding.');
  }
  if (input.dspActive) {
    sampleMutatingReasons.push('Active EQ, balance, or limiter DSP modifies PCM samples.');
  }
  if (input.resamplingActive) {
    sampleMutatingReasons.push(
      'Sample-rate conversion or clock-drift resampling modifies PCM samples.',
    );
  }
  if (input.softwareVolumeActive) {
    sampleMutatingReasons.push('Software gain attenuation is active instead of hardware volume.');
  }
  if (input.mixingActive || input.endpointCount > 1) {
    timingReasons.push(
      'Multi-destination group mixing or synchronized delay compensation modifies sample timing.',
    );
  }
  if (input.compensationDelayMs > 0.01) {
    timingReasons.push(
      'Integer-sample delay buffer shifts presentation time (sample values preserved only when DSP/resampling are off).',
    );
  }
  const reasons = [...sampleMutatingReasons, ...timingReasons];
  const sampleValuesPreserved = sampleMutatingReasons.length === 0;
  const unmodifiedSourceBitstream = reasons.length === 0;
  return {
    eligible: unmodifiedSourceBitstream,
    sampleValuesPreserved,
    unmodifiedSourceBitstream,
    reasons,
  };
}

export type SyncUiStatus =
  | 'synchronizing'
  | 'synchronized'
  | 'calibrating'
  | 'limited-sync'
  | 'unknown-latency'
  | 'reconnecting'
  | 'calibration-recommended'
  | 'incompatible-latency-budget'
  | 'calibration-failed';

export type CalibrationAudioBackend =
  | 'coreaudio'
  | 'wasapi'
  | 'winmm'
  | 'pipewire'
  | 'pulseaudio'
  | 'alsa'
  | 'jack'
  | 'android-audiotrack'
  | 'ios-avaudiosession'
  | 'network-protocol'
  | 'unknown';

export type CalibrationBluetoothProfile = 'none' | 'a2dp' | 'hfp' | 'hsp' | 'le-audio';

export type CalibrationMeasurementMethod =
  | 'acoustic-desktop-mic'
  | 'acoustic-mobile-app'
  | 'acoustic-mobile-browser'
  | 'hardware-timestamp'
  | 'manual';

export interface CalibrationContextKey {
  readonly physicalDeviceId: string;
  readonly endpointId: string;
  readonly protocol: MediaProtocolId;
  readonly hubId: string;
  readonly audioBackend: CalibrationAudioBackend;
  readonly bluetoothProfile: CalibrationBluetoothProfile;
  readonly codec: string;
  readonly sampleRate: number;
  readonly channelLayout: ChannelLayoutId;
  readonly listeningPositionId: string;
}

export interface RoomCorrectionExtension {
  readonly enabled: boolean;
  readonly impulseResponseId?: string;
  readonly gainTrimDb?: number;
  readonly updatedAt?: number;
}

/**
 * Persistent endpoint calibration profile keyed by full audio path context.
 * Automatically invalidated when Bluetooth profile, codec, backend, Hub, sample rate, or layout changes.
 */
export interface ExtendedCalibrationProfile extends CalibrationContextKey {
  readonly id: string;
  readonly contextKey: string;
  readonly measuredTotalLatencyMs: number;
  readonly relativeOffsetMs: number;
  readonly manualOffsetMs: number;
  readonly acousticDistanceMeters?: number;
  readonly includesAcousticDistance: boolean;
  readonly confidence: number;
  readonly snrDb: number;
  readonly trialCount: number;
  readonly residualJitterMs: number;
  readonly method: CalibrationMeasurementMethod;
  readonly micProcessingDisabled?: boolean;
  readonly calibratedAt: number;
  readonly invalidatedReason?: string;
  /** Independent future-ready room-EQ / FIR room-correction hook. */
  readonly roomCorrection?: RoomCorrectionExtension;
}

export function buildExtendedCalibrationKey(ctx: CalibrationContextKey): string {
  return [
    ctx.physicalDeviceId,
    ctx.endpointId,
    ctx.protocol,
    ctx.hubId,
    ctx.audioBackend,
    ctx.bluetoothProfile,
    ctx.codec.toLowerCase(),
    String(ctx.sampleRate),
    ctx.channelLayout,
    ctx.listeningPositionId || 'default',
  ].join('|');
}

export interface CalibrationValidationResult {
  readonly valid: boolean;
  readonly reasons: readonly string[];
}

/**
 * Validates whether a stored calibration profile still matches the active audio route context.
 */
export function validateCalibrationProfileForContext(
  profile: ExtendedCalibrationProfile,
  current: CalibrationContextKey,
  options?: { readonly maxAgeMs?: number; readonly nowMs?: number },
): CalibrationValidationResult {
  const reasons: string[] = [];
  if (profile.invalidatedReason) {
    reasons.push(`explicitly_invalidated:${profile.invalidatedReason}`);
  }
  if (
    profile.physicalDeviceId !== current.physicalDeviceId ||
    profile.endpointId !== current.endpointId
  ) {
    reasons.push('endpoint_changed');
  }
  if (profile.protocol !== current.protocol) {
    reasons.push(`protocol_changed:${profile.protocol}->${current.protocol}`);
  }
  if (profile.hubId !== current.hubId) {
    reasons.push(`hub_changed:${profile.hubId}->${current.hubId}`);
  }
  if (profile.audioBackend !== current.audioBackend) {
    reasons.push(`backend_changed:${profile.audioBackend}->${current.audioBackend}`);
  }
  if (profile.bluetoothProfile !== current.bluetoothProfile) {
    reasons.push(
      `bluetooth_profile_changed:${profile.bluetoothProfile}->${current.bluetoothProfile}`,
    );
  }
  if (profile.codec.toLowerCase() !== current.codec.toLowerCase()) {
    reasons.push(`codec_changed:${profile.codec}->${current.codec}`);
  }
  if (profile.sampleRate !== current.sampleRate) {
    reasons.push(`sample_rate_changed:${profile.sampleRate}->${current.sampleRate}`);
  }
  if (profile.channelLayout !== current.channelLayout) {
    reasons.push(`layout_changed:${profile.channelLayout}->${current.channelLayout}`);
  }
  if ((profile.listeningPositionId || 'default') !== (current.listeningPositionId || 'default')) {
    reasons.push('listening_position_changed');
  }
  if (options?.maxAgeMs && options.nowMs !== undefined) {
    if (options.nowMs - profile.calibratedAt > options.maxAgeMs) {
      reasons.push('calibration_expired');
    }
  }
  if (profile.confidence < 0.35 && profile.method !== 'manual') {
    reasons.push('low_confidence');
  }
  return { valid: reasons.length === 0, reasons };
}
