/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { CameraSnapshotFrame } from './native.js';
export type CameraPreviewSnapshot = CameraSnapshotFrame | string;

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
  )
    throw new Error('Invalid camera view.');
  const { id, camera, hub, action } = value;
  if (action !== 'open' && action !== 'play' && action !== 'pause' && action !== 'close')
    throw new Error('Invalid camera view action.');
  return { id, camera, hub, action };
}
