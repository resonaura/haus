/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState } from 'react';
import { Popover } from '@haus/ui';
import { CameraPtzPanel, CameraToolButton } from '@haus/ui/components';
import { buildAction, type HassEntity } from '../../model';
import type { Action } from '../../hooks/useHaus';
import { cameraPtzButtons } from './ptz-controls';

export function CameraPtzControls({
  entities,
  onAction,
  onError,
}: {
  entities: HassEntity[];
  onAction: (action: Action) => Promise<void>;
  onError: (reason: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const controls = useMemo(() => cameraPtzButtons(entities), [entities]);
  if (!controls) return null;
  const available = (key: keyof typeof controls) => {
    const entity = controls[key];
    return Boolean(entity && !['unavailable', 'unknown'].includes(entity.state));
  };
  return (
    <Popover
      baseId="camera-ptz"
      minWidth={208}
      maxHeight={350}
      paddingPx={14}
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <CameraToolButton
          id="camera-ptz-toggle"
          icon="move"
          label="Camera movement controls"
          active={open}
          onPress={() => setOpen(!open)}
        />
      }
    >
      <CameraPtzPanel
        disabled={false}
        controls={{
          up: available('up'),
          down: available('down'),
          left: available('left'),
          right: available('right'),
          stop: available('stop'),
          home: available('home'),
          zoomIn: available('zoomIn'),
          zoomOut: available('zoomOut'),
        }}
        onPress={(key) => {
          const entity = controls[key];
          if (entity && available(key)) void onAction(buildAction(entity, 'press')).catch(onError);
        }}
      />
    </Popover>
  );
}
