/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HausDevice } from '@haus/core';
import type { StandaloneHomeService } from '../../home/home.service.js';
import type { CameraService } from '../types.js';
import { DefaultCameraService } from '../camera.service.js';

/** Restore offline descriptors so persisted snapshots and identities survive provider startup delays. */
export async function reconcilePersistedCameras(
  home: StandaloneHomeService | undefined,
  cameras: CameraService,
  isConfigured: (device: HausDevice) => boolean,
): Promise<void> {
  if (!home) return;
  const activeIds = new Set((await cameras.listCameras()).map((cam) => cam.id));
  for (const device of home.listDevices()) {
    if (device.source.instanceId !== 'haus-cameras' || activeIds.has(device.id)) continue;
    const hasUserPlacement = Boolean(
      (device.roomId && device.roomId !== 'unassigned' && device.roomId !== 'default') ||
      device.opaqueMetadata?.roomAssignment ||
      device.opaqueMetadata?.nameAssignment,
    );
    if (!isConfigured(device) && !hasUserPlacement) {
      home.removeDevice(device.id);
      continue;
    }
    const endpoints = device.endpoints.map((endpoint) =>
      endpoint.capabilities.some((cap) => cap.id === 'video') && !endpoint.mediaId
        ? { ...endpoint, mediaId: device.id, category: endpoint.category ?? 'cameras' }
        : endpoint,
    );
    if (cameras instanceof DefaultCameraService)
      cameras.registerCamera({
        id: device.id,
        name: device.name,
        ...(device.manufacturer ? { manufacturer: device.manufacturer } : {}),
        ...(device.model ? { model: device.model } : {}),
        ...(device.address ? { hausId: device.address } : {}),
        enabled: false,
        providerAvailable: false,
      });
    home.registerDevice({
      ...device,
      availability: 'offline',
      endpoints,
    });
  }
}
