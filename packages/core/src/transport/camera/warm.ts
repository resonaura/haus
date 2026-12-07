/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export interface CameraWarmRequest {
  readonly id: string;
  readonly camera: string;
  readonly hub: string;
  readonly action: 'open' | 'play' | 'pause' | 'close';
}

export function parseCameraWarmRequest(value: unknown): CameraWarmRequest {
  if (!value || typeof value !== 'object') throw new Error('Invalid camera view.');
  if (
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.id) ||
    !('camera' in value) ||
    typeof value.camera !== 'string' ||
    !/^camera\.[a-z0-9_]+$/.test(value.camera) ||
    !('hub' in value) ||
    typeof value.hub !== 'string' ||
    value.hub.length > 2048 ||
    !('action' in value) ||
    !['open', 'play', 'pause', 'close'].includes(String(value.action))
  ) {
    throw new Error('Invalid camera view.');
  }
  const { id, camera, hub, action } = value;
  if (action !== 'open' && action !== 'play' && action !== 'pause' && action !== 'close') {
    throw new Error('Invalid camera view action.');
  }
  return { id, camera, hub, action };
}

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
