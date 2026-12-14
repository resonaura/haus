/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/*
 * Ports the camera domain consumes and the recording runtime (events/runtime.module.ts)
 * implements (Phase 78 §9). Camera owns these tokens, so it never imports the recording
 * implementation; a Hub profile without recording simply leaves them unbound.
 */

import type { Recorder } from '../events/recorder/recorder.js';
import type { HomeKitCameras } from './homekit.js';

/** Persisted per-camera settings, implemented by RecordingStore. */
export interface CameraSettingsStore {
  overrides(): Promise<Record<string, unknown>>;
  patchCamera(id: string, changes: Record<string, unknown>): Promise<void>;
}

/** The part of the recording engine the camera domain drives. */
export type CameraRecorder = Pick<Recorder, 'trigger' | 'buffers' | 'bufferDirectory'>;

/** HomeKit camera publication status and pairing (HomeKitCameras). */
export type CameraHomeKit = Pick<HomeKitCameras, 'status' | 'pairing' | 'managePairing' | 'tick'>;

export interface CameraRecordingSync {
  syncNow(): void;
}

type RtspSource = { rtspUrl?: string; nativeSource?: { url?: string } } | undefined;

/** First RTSP URL among an integrated, native and session camera record. */
export function cameraRtspUrl(
  cam: RtspSource,
  native: unknown,
  session: unknown,
): string | undefined {
  return (
    cam?.rtspUrl ??
    (native as RtspSource)?.rtspUrl ??
    (session as RtspSource)?.rtspUrl ??
    (session as RtspSource)?.nativeSource?.url
  );
}

/** Persisted overrides merged with in-memory ones (used when no settings store is bound). */
export function mergeCameraOverrides(
  persisted: Record<string, unknown>,
  memory: ReadonlyMap<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const merged: Record<string, Record<string, unknown>> = {};
  for (const [id, value] of Object.entries(persisted)) {
    if (value && typeof value === 'object' && !Array.isArray(value))
      merged[id] = value as Record<string, unknown>;
  }
  for (const [id, value] of memory) merged[id] = { ...merged[id], ...value };
  return merged;
}

/** Persisted per-camera settings (RecordingStore). */
export const CAMERA_SETTINGS_STORE = Symbol('CAMERA_SETTINGS_STORE');
/** Recording engine: event triggers and live buffers (Recorder). */
export const CAMERA_RECORDER = Symbol('CAMERA_RECORDER');
/** HomeKit camera publication (HomeKitCameras). */
export const CAMERA_HOMEKIT = Symbol('CAMERA_HOMEKIT');
/** Recording ownership resync after camera changes (RecordingOwner). */
export const CAMERA_RECORDING_SYNC = Symbol('CAMERA_RECORDING_SYNC');

/** Backup change notifier for camera settings. */
export const RECORDING_BACKUPS = Symbol('RECORDING_BACKUPS');
/** Cluster-aware NVR camera sessions. */
export const RECORDING_SESSIONS = Symbol('RECORDING_SESSIONS');
/** Camera integration configuration supplied by the recording runtime. */
export const RECORDING_CONFIG = Symbol('RECORDING_CONFIG');
