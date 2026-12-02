/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface CameraWarmStatus {
  readonly warm: boolean;
  readonly retentionAllowed?: boolean;
  readonly streamPath?: string;
  readonly nativeStreamPath?: string;
  readonly transport?: string;
  readonly reason?: string;
}

export function parseCameraWarmStatus(value: unknown): CameraWarmStatus {
  if (!value || typeof value !== 'object' || !('warm' in value) || typeof value.warm !== 'boolean')
    throw new Error('The camera did not acknowledge its warm session.');
  return {
    warm: value.warm,
    retentionAllowed: 'retentionAllowed' in value && value.retentionAllowed === true,
    streamPath:
      'streamPath' in value && typeof value.streamPath === 'string' ? value.streamPath : undefined,
    nativeStreamPath:
      'nativeStreamPath' in value && typeof value.nativeStreamPath === 'string'
        ? value.nativeStreamPath
        : undefined,
    transport:
      'transport' in value && typeof value.transport === 'string' ? value.transport : undefined,
    reason: 'reason' in value && typeof value.reason === 'string' ? value.reason : undefined,
  };
}
