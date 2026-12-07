/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useState } from 'react';
import { Box, HausButton, Text } from '@haus/ui';
import { Dialog } from '@haus/ui/components';
import { deviceArea } from '@haus/ha/view/registry';
import type { Area, Snapshot } from '../../model';
import type { RegistryController } from '@haus/ha/ui/registry';
export function RoomDelete({
  room,
  snapshot,
  registry,
  onClose,
  onDeleted,
}: {
  room: Area;
  snapshot: Snapshot;
  registry: RegistryController;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const devices = snapshot.devices.filter(
    (device) => deviceArea(device, snapshot.devices) === room.area_id,
  ).length;
  const entities = snapshot.entities.filter(
    (entry) => !entry.device_id && entry.area_id === room.area_id,
  ).length;
  return (
    <Dialog
      title={`Remove ${room.name}?`}
      className="room-editor"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <Text semantic="p" className="registry-help">
        {devices
          ? `${devices} ${devices === 1 ? 'device will' : 'devices will'} become unassigned. `
          : ''}
        {entities
          ? `${entities} standalone ${entities === 1 ? 'control will' : 'controls will'} become unassigned. `
          : ''}
        Your devices stay connected. Scenes and automations remain saved; any rules that target this
        room will need a new room.
      </Text>
      {error && (
        <Text semantic="p" role="alert" className="form-error">
          {error}
        </Text>
      )}
      <Box className="registry-dialog-actions">
        <HausButton variant="plain" isDisabled={busy} onPress={onClose}>
          Keep room
        </HausButton>
        <HausButton
          variant="filled"
          destructive
          isPending={busy}
          isDisabled={busy}
          onPress={() => {
            setBusy(true);
            setError('');
            void registry
              .deleteRoom(room.area_id)
              .then(onDeleted)
              .catch((reason) => setError(reason.message))
              .finally(() => setBusy(false));
          }}
        >
          Remove room
        </HausButton>
      </Box>
    </Dialog>
  );
}
