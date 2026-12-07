/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo } from 'react';
import { cameraPtzButtons } from '@haus/core/transport';
import { relatedCameraAccessories } from '@haus/ha/view/device-relationships';
import type { HausAccessory } from '@haus/ha/view/types';
import type { CameraPtzControlAvailability } from '@haus/ui/components';

export function useRelatedCameraControls(
  camera: HausAccessory | undefined,
  accessories: readonly HausAccessory[],
) {
  return useMemo(() => {
    const related = camera ? relatedCameraAccessories(accessories, camera.primaryEntityId) : [];
    const relatedEntities = [
      ...new Map(
        related
          .flatMap((accessory) => [accessory.state, ...accessory.secondaryEntities])
          .map((entity) => [entity.entity_id, entity]),
      ).values(),
    ];
    const ptzButtons = cameraPtzButtons(relatedEntities);
    const ptzAvailability: CameraPtzControlAvailability = {
      up: Boolean(ptzButtons?.up),
      down: Boolean(ptzButtons?.down),
      left: Boolean(ptzButtons?.left),
      right: Boolean(ptzButtons?.right),
      zoomIn: Boolean(ptzButtons?.zoomIn),
      zoomOut: Boolean(ptzButtons?.zoomOut),
      stop: Boolean(ptzButtons?.stop),
      home: Boolean(ptzButtons?.home),
    };
    return { relatedEntities, ptzButtons, ptzAvailability, hasPtz: Boolean(ptzButtons) };
  }, [camera, accessories]);
}
