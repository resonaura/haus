/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useMemo } from 'react';
import { CameraOfflinePanel, CameraReconnectDialog } from '@haus/ui/components';
import type { HassEntity } from '../../../model';
import { nativeApi } from '../../../ha/management';
import { createCameraReconnectPort } from '../../../../../shared/camera/reconnect';
import { notifyPendingTuyaCamerasChanged } from '../../connections/flow/tuya-camera-pending';
import './reconnect.scss';

export interface TuyaCameraReconnectTarget {
  readonly cameraId: string;
  readonly bridgeId: string;
  readonly cameraName: string;
}

export function tuyaReconnectTargetForEntity(entity: HassEntity): TuyaCameraReconnectTarget | null {
  const attrs = entity.attributes;
  if (attrs.haus_bridge_provider !== 'tuya' || attrs.haus_auth_expired !== true) return null;
  const bridgeId = typeof attrs.haus_bridge_id === 'string' ? attrs.haus_bridge_id.trim() : '';
  if (!bridgeId) return null;
  return {
    cameraId: entity.entity_id,
    bridgeId,
    cameraName: String(attrs.friendly_name ?? 'Tuya Camera'),
  };
}

export function TuyaCameraReconnectModal({
  target,
  onReconnected,
  onClose,
}: {
  readonly target: TuyaCameraReconnectTarget;
  readonly onReconnected?: () => void;
  readonly onClose: () => void;
}) {
  const port = useMemo(
    () =>
      createCameraReconnectPort((input) => nativeApi().helper(input), target.cameraId, {
        ...target,
        name: target.cameraName,
        request: (input) => nativeApi().nativeProviders(input),
      }),
    [target.cameraId, target.bridgeId, target.cameraName],
  );
  return (
    <CameraReconnectDialog
      port={port}
      title={target.cameraName}
      onClose={onClose}
      onConnected={() => {
        notifyPendingTuyaCamerasChanged();
        onReconnected?.();
        onClose();
      }}
    />
  );
}

export function CameraReconnectNotice({
  entity,
  message,
  onRetry,
}: {
  readonly entity: HassEntity;
  readonly message: string;
  readonly onRetry: () => void;
}) {
  const target = tuyaReconnectTargetForEntity(entity);
  const port = useMemo(
    () =>
      createCameraReconnectPort(
        (input) => nativeApi().helper(input),
        entity.entity_id,
        target
          ? {
              ...target,
              name: target.cameraName,
              request: (input) => nativeApi().nativeProviders(input),
            }
          : undefined,
      ),
    [entity.entity_id, target?.bridgeId, target?.cameraName],
  );
  return (
    <CameraOfflinePanel
      title={String(entity.attributes.friendly_name ?? 'Camera')}
      message={message}
      port={port}
      onRetry={onRetry}
    />
  );
}
