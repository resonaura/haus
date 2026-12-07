/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { recordingDay, type CameraDeviceConfig } from '../camera-history.js';

export function shiftCameraDay(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00`);
  date.setDate(date.getDate() + delta);
  return recordingDay(date);
}

export function createDemoCameraConfig(cameraId: string): CameraDeviceConfig {
  return {
    id: cameraId,
    enabled: true,
    motionDetection: { enabled: true, mode: 'objects' },
    homekit: {
      enabled: false,
      processor: 'auto',
      state: 'off',
      recording: false,
      prebufferReady: false,
      talkback: true,
      paired: false,
      pairingManagement: true,
    },
  };
}

export function formatManualRecordingError(err: unknown): string {
  const msg = err instanceof Error ? err.message : 'Recording failed.';
  return msg === 'recording_disabled' ? 'Enable camera recording in Camera settings first.' : msg;
}
