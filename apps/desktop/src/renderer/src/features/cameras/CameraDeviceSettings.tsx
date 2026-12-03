/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Box, HausButton, Heading } from '@haus/ui';
import { Eye, EyeOff } from 'lucide-react';
import { cameraControls } from '@haus/ha/view/controls/camera';
import {
  CameraMetadata,
  CameraRelatedControls,
  CameraTalkbackDestinationCard,
} from '@haus/ui/components';
import { buildAction } from '@haus/ha/view/controls/action';
import { cameraSpotlightCommand } from '@haus/core/transport';
import { cameraSettings } from '../../ha/camera-settings';
import { useElectronCameraTalkback } from '../media/MediaHost';
import { serverRequest } from '../servers/server-api';
import { useRef, useState } from 'react';
import { MotionCaptureSettings } from './MotionCaptureSettings';
import { CameraHomeKitSettings } from './CameraHomeKitSettings';
import { CameraOperatingSettings } from './CameraOperatingSettings';
import { useCameraSettings } from '../../hooks/useCameraSettings';
import {
  deriveDeviceHausAddress,
  deriveEndpointHausAddress,
  type HassEntity,
  type HausAccessory,
} from '../../model';
import type { Action } from '../../hooks/useHaus';
export function CameraDeviceSettings({
  entity,
  related,
  hiddenFromHome,
  hiddenFromApp,
  onToggleHomeVisibility,
  onToggleAppVisibility,
  onAction,
  onError,
}: {
  entity: HassEntity;
  related: HausAccessory[];
  hiddenFromHome: boolean;
  hiddenFromApp: boolean;
  onToggleHomeVisibility: () => void;
  onToggleAppVisibility: () => void;
  onAction: (action: Action) => Promise<void>;
  onOpenRelated: (id: string) => void;
  onError: (reason: unknown) => void;
}) {
  const camera = useCameraSettings(entity.entity_id);
  const talkback = useElectronCameraTalkback(entity.entity_id);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const operatingIds = new Set(Object.values(camera?.operating ?? {}).map((control) => control.id));
  const relatedEntities = related.flatMap((accessory) => [
    accessory.state,
    ...accessory.secondaryEntities,
  ]);
  const spotlight = camera?.spotlight;
  const relatedControls = cameraControls(
    entity.entity_id,
    String(entity.attributes.friendly_name ?? ''),
    relatedEntities,
    operatingIds,
    undefined,
    spotlight,
  );
  const cameraAccessory = related.find(
    (item) =>
      item.primaryEntityId === entity.entity_id || item.entityIds.includes(entity.entity_id),
  );
  const cameraHausId =
    cameraAccessory?.hausId ??
    deriveDeviceHausAddress({
      category: 'camera',
      primaryDomain: 'camera',
      areaId: cameraAccessory?.areaId,
      deviceName: String(entity.attributes.friendly_name ?? entity.entity_id),
      deviceId: cameraAccessory?.deviceId ?? entity.entity_id,
    });
  const cameraEntityHausId =
    cameraAccessory?.entityHausIds?.[entity.entity_id] ??
    deriveEndpointHausAddress({
      domain: 'camera',
      category: 'camera',
      entityId: entity.entity_id,
      entityName:
        typeof entity.attributes.friendly_name === 'string'
          ? entity.attributes.friendly_name
          : undefined,
      deviceAddress: cameraHausId,
    });

  return (
    <>
      <Heading level={3}>Camera settings</Heading>
      <MotionCaptureSettings cameraId={entity.entity_id} />
      <CameraOperatingSettings cameraId={entity.entity_id} />
      <CameraHomeKitSettings key={entity.entity_id} cameraId={entity.entity_id} />
      <CameraRelatedControls
        items={relatedControls}
        pending={pending}
        onAction={(id, intent, value) => {
          if (busy.current) return;
          busy.current = true;
          setPending(true);
          void (async () => {
            if (spotlight?.id === id) {
              await serverRequest(
                'POST',
                `/api/cameras/${encodeURIComponent(entity.entity_id)}/spotlight`,
                {
                  entityId: id,
                  ...cameraSpotlightCommand(spotlight, intent, value),
                },
              );
              await cameraSettings.refresh(true);
            } else {
              const target = relatedEntities.find((item) => item.entity_id === id);
              if (target) await onAction(buildAction(target, intent, value));
            }
          })()
            .catch(onError)
            .finally(() => {
              busy.current = false;
              setPending(false);
            });
        }}
      />
      {talkback.destination && talkback.onChange && (
        <CameraTalkbackDestinationCard
          destination={talkback.destination}
          hubOptions={talkback.hubOptions}
          speakerOptions={talkback.speakerOptions}
          pending={pending}
          onChange={talkback.onChange}
        />
      )}
      <Box className="camera-visibility">
        <HausButton variant="secondary" onPress={onToggleHomeVisibility}>
          {hiddenFromHome ? <Eye size={15} /> : <EyeOff size={15} />}
          {hiddenFromHome ? 'Show on Home' : 'Hide from Home view'}
        </HausButton>
        <HausButton variant="secondary" onPress={onToggleAppVisibility}>
          {hiddenFromApp ? <Eye size={15} /> : <EyeOff size={15} />}
          {hiddenFromApp ? 'Restore to app' : 'Hide from app'}
        </HausButton>
      </Box>
      <CameraMetadata
        id="camera-identifiers"
        rows={[
          { label: 'Haus ID', value: cameraHausId, mono: true },
          { label: 'Endpoint ID', value: cameraEntityHausId, mono: true },
          { label: 'Entity', value: entity.entity_id, mono: true },
          ...(cameraAccessory?.deviceId
            ? [{ label: 'Backend device', value: cameraAccessory.deviceId, mono: true }]
            : []),
          { label: 'State', value: entity.state },
        ]}
      />
    </>
  );
}
