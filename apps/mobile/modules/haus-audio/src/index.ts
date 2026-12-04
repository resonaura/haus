/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { requireOptionalNativeModule } from 'expo';
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';

export interface MobileAudioCapabilities {
  readonly platform: string;
  readonly supportsBackgroundSystemCapture: boolean;
  readonly captureMechanism:
    'android-audio-playback-capture' | 'ios-replaykit-broadcast' | 'unsupported';
  readonly supportsNativeRoutePicker: boolean;
  readonly limitationNote?: string;
}

export interface MobileOutputTimingSnapshot {
  readonly platform: 'android' | 'ios' | string;
  readonly sampleRate: number;
  readonly outputLatencyMs: number | null;
  readonly inputLatencyMs?: number | null;
  readonly ioBufferDurationMs?: number;
  readonly routePortType?: string;
  readonly routeName?: string;
  readonly bluetoothProfile?: 'none' | 'a2dp' | 'hfp' | 'le-audio' | string;
  readonly hasHardwareTimestamp: boolean;
  readonly includesBluetoothDelay?: boolean;
}

export interface MobileCalibrationCaptureState {
  readonly active: boolean;
  readonly sampleRate: number;
  readonly channelCount: number;
  readonly audioSource: string;
  readonly inputRouteName?: string;
  readonly echoCancellation: boolean;
  readonly noiseSuppression: boolean;
  readonly autoGainControl: boolean;
  readonly processingControlled: boolean;
  readonly captureMechanism: 'native-mobile';
}

export interface MobileAmbientNoiseResult {
  readonly ambientDbfs: number;
  readonly peakAmplitude: number;
  readonly clipped: boolean;
  readonly acceptable: boolean;
  readonly sampleCount: number;
  readonly sampleRate: number;
  readonly startSamplePosition: number;
}

export interface MobileChirpArrivalResult {
  readonly accepted: boolean;
  readonly arrivalOffsetMs: number;
  readonly arrivalSamplePosition: number;
  readonly captureStartSamplePosition: number;
  readonly sampleRate: number;
  readonly snrDb: number;
  readonly peakCorrelation: number;
  readonly peakAmplitude: number;
  readonly clipped: boolean;
  readonly confidence: number;
  readonly processingControlled: boolean;
  readonly hostTimestampNs: number;
  readonly windowStartNano: number;
  readonly rejectedReason: string;
}

interface NativeHausAudioInterface {
  checkMicrophonePermission?(): Promise<boolean>;
  requestMicrophonePermission?(): Promise<boolean>;
  presentOutputRoutePicker?(): Promise<boolean>;
  getOutputTimingSnapshot?(): Promise<MobileOutputTimingSnapshot>;
  startCalibrationCapture?(sampleRate?: number): Promise<MobileCalibrationCaptureState>;
  measureAmbientNoise?(durationMs?: number): Promise<MobileAmbientNoiseResult>;
  measureChirpArrival?(options?: {
    readonly windowMs?: number;
    readonly chirpDurationMs?: number;
    readonly startHz?: number;
    readonly endHz?: number;
  }): Promise<MobileChirpArrivalResult>;
  stopCalibrationCapture?(): Promise<boolean>;
  startSystemAudioCapture?(options: {
    readonly sampleRate: number;
    readonly channels: number;
    readonly hubUrl?: string;
    readonly routeId?: string;
    readonly authToken?: string;
  }): Promise<boolean>;
  stopSystemAudioCapture?(): Promise<boolean>;
}

function getNativeModule(): NativeHausAudioInterface | undefined {
  const expoMod = requireOptionalNativeModule<NativeHausAudioInterface>('HausAudio');
  if (expoMod) return expoMod;
  const mods = NativeModules as Record<string, NativeHausAudioInterface | undefined>;
  return mods.HausAudio ?? mods.HausAudioModule;
}

export function getMobileAudioCapabilities(): MobileAudioCapabilities {
  if (Platform.OS === 'android') {
    return {
      platform: 'android',
      supportsBackgroundSystemCapture: true,
      captureMechanism: 'android-audio-playback-capture',
      supportsNativeRoutePicker: true,
      limitationNote:
        'Requires MediaProjection consent; apps setting ALLOW_CAPTURE_BY_NONE or DRM hardware protection cannot be captured per Android policy.',
    };
  }
  if (Platform.OS === 'ios') {
    return {
      platform: 'ios',
      supportsBackgroundSystemCapture: false,
      captureMechanism: 'ios-replaykit-broadcast',
      supportsNativeRoutePicker: true,
      limitationNote:
        'iOS prohibits silent third-party app audio interception; AirPlay (AVRoutePickerView) or user-triggered ReplayKit Broadcast is used.',
    };
  }
  return {
    platform: Platform.OS,
    supportsBackgroundSystemCapture: false,
    captureMechanism: 'unsupported',
    supportsNativeRoutePicker: false,
  };
}

export async function checkMobileMicrophonePermission(): Promise<boolean> {
  const native = getNativeModule();
  if (native?.checkMicrophonePermission) {
    return native.checkMicrophonePermission();
  }
  if (Platform.OS === 'android' && PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) {
    return PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  }
  return false;
}

export async function requestMobileMicrophonePermission(): Promise<boolean> {
  const native = getNativeModule();
  if (native?.requestMicrophonePermission) {
    return native.requestMicrophonePermission();
  }
  if (Platform.OS === 'android' && PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) {
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    return result === PermissionsAndroid.RESULTS.GRANTED;
  }
  return false;
}

export async function presentMobileOutputRoutePicker(): Promise<boolean> {
  const native = getNativeModule();
  if (native?.presentOutputRoutePicker) {
    return native.presentOutputRoutePicker();
  }
  return false;
}

export async function startMobileSystemAudioCapture(options?: {
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly hubUrl?: string;
  readonly routeId?: string;
  readonly authToken?: string;
}): Promise<boolean> {
  const native = getNativeModule();
  if (!native?.startSystemAudioCapture) return false;
  return native.startSystemAudioCapture({
    sampleRate: options?.sampleRate ?? 48_000,
    channels: options?.channels ?? 2,
    ...(options?.hubUrl ? { hubUrl: options.hubUrl } : {}),
    ...(options?.routeId ? { routeId: options.routeId } : {}),
    ...(options?.authToken ? { authToken: options.authToken } : {}),
  });
}

export async function stopMobileSystemAudioCapture(): Promise<boolean> {
  const native = getNativeModule();
  if (!native?.stopSystemAudioCapture) return false;
  return native.stopSystemAudioCapture();
}

export async function getMobileOutputTimingSnapshot(): Promise<
  MobileOutputTimingSnapshot | undefined
> {
  const native = getNativeModule();
  if (!native?.getOutputTimingSnapshot) return undefined;
  return native.getOutputTimingSnapshot();
}

export async function startMobileCalibrationCapture(
  sampleRate?: number,
): Promise<MobileCalibrationCaptureState> {
  const native = getNativeModule();
  if (!native?.startCalibrationCapture) {
    throw new Error('native_mobile_calibration_capture_unavailable');
  }
  return native.startCalibrationCapture(sampleRate ?? 48_000);
}

export async function measureMobileAmbientNoise(
  durationMs = 800,
): Promise<MobileAmbientNoiseResult> {
  const native = getNativeModule();
  if (!native?.measureAmbientNoise) {
    throw new Error('native_mobile_calibration_capture_unavailable');
  }
  return native.measureAmbientNoise(durationMs);
}

export async function measureMobileChirpArrival(options?: {
  readonly windowMs?: number;
  readonly chirpDurationMs?: number;
  readonly startHz?: number;
  readonly endHz?: number;
}): Promise<MobileChirpArrivalResult> {
  const native = getNativeModule();
  if (!native?.measureChirpArrival) {
    throw new Error('native_mobile_calibration_capture_unavailable');
  }
  return native.measureChirpArrival(options);
}

export async function stopMobileCalibrationCapture(): Promise<boolean> {
  const native = getNativeModule();
  if (!native?.stopCalibrationCapture) return false;
  return native.stopCalibrationCapture();
}
