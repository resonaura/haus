/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CalibrationAudioBackend, CalibrationBluetoothProfile } from './latency.js';
import type { ChannelLayoutId, MediaProtocolId } from './types.js';

export type CalibrationCaptureMode = 'desktop-mic' | 'mobile-app' | 'mobile-browser';

export type CalibrationSessionStage =
  | 'waiting-for-mic'
  | 'ambient-check'
  | 'speaker-identify'
  | 'measuring'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface CalibrationMicrophoneCapabilities {
  readonly sampleRate: number;
  readonly channelCount: number;
  readonly echoCancellation: boolean | 'unknown';
  readonly noiseSuppression: boolean | 'unknown';
  readonly autoGainControl: boolean | 'unknown';
  readonly processingControlled: boolean;
  readonly captureMechanism: 'audio-worklet' | 'script-processor' | 'native-mobile' | 'desktop-hal';
  readonly userAgent?: string;
}

export interface CalibrationChirpSpec {
  readonly kind: 'log-chirp';
  readonly sampleRate: number;
  readonly durationMs: number;
  readonly startHz: number;
  readonly endHz: number;
  readonly amplitudeLinear: number;
  readonly trialsPerSpeaker: number;
}

export interface CalibrationTargetSpeaker {
  readonly physicalDeviceId: string;
  readonly endpointId: string;
  readonly label: string;
  readonly protocol: MediaProtocolId;
  readonly hubId: string;
  readonly audioBackend: CalibrationAudioBackend;
  readonly bluetoothProfile: CalibrationBluetoothProfile;
  readonly codec: string;
  readonly sampleRate: number;
  readonly channelLayout: ChannelLayoutId;
  readonly status: 'pending' | 'identifying' | 'measuring' | 'measured' | 'failed';
  readonly trialsCompleted: number;
  readonly baselineCompensationMs?: number;
  readonly measuredArrivalMs?: number;
  readonly measuredRelativeMs?: number;
  readonly computedCompensationDelayMs?: number;
  readonly confidence?: number;
  readonly snrDb?: number;
  readonly residualJitterMs?: number;
  readonly errorReason?: string;
}

export interface CalibrationSessionSnapshot {
  readonly sessionId: string;
  readonly routeId?: string;
  readonly listeningPositionId: string;
  readonly captureMode: CalibrationCaptureMode;
  readonly stage: CalibrationSessionStage;
  readonly chirpSpec: CalibrationChirpSpec;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly updatedAtMs: number;
  readonly micConnected: boolean;
  readonly micLabel?: string;
  readonly micCapabilities?: CalibrationMicrophoneCapabilities;
  readonly ambientNoiseDbfs?: number;
  readonly ambientNoiseAcceptable?: boolean;
  readonly recordingActive: boolean;
  readonly activeSpeakerIndex: number;
  readonly targets: readonly CalibrationTargetSpeaker[];
  readonly verificationResidualMs?: number;
  readonly verificationBeforeSkewMs?: number;
  readonly verificationPassed?: boolean;
  readonly verificationRolledBack?: boolean;
  readonly claimed?: boolean;
  readonly deepLinkUrl: string;
  readonly browserUrl: string;
  readonly secureContextRequired: boolean;
  readonly qrReachableFromPhone?: boolean;
  readonly qrReachabilityReason?: string;
  readonly selfSignedTls?: boolean;
  readonly certificateDownloadUrl?: string;
  readonly errorMessage?: string;
  readonly savedProfileIds: readonly string[];
}

export function isCalibrationTokenFormatValid(token: string): boolean {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(token);
}
