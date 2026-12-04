/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import { REMOTE_LIMITS, type RemoteLayout } from '@haus/core/remote';
import { colorToken, corners, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  HausButton,
  HausSelect,
  HausSwitch,
  Row,
  Stack,
  Text,
  TextInput,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { Field, Stepper } from './fields.js';
import { RemoteGlyph } from './glyph.js';
import { RemoteIconPicker } from './picker.js';
import type { RemoteDeviceInfo } from './types.js';

const ANY_DEVICE = '__any__';

/** Remote-level options shown while no key is selected. */
export function RemoteSettings({
  remote,
  devices,
  canDelete,
  onChange,
  onGrid,
  onDelete,
}: {
  readonly remote: RemoteLayout;
  readonly devices: readonly RemoteDeviceInfo[];
  readonly canDelete: boolean;
  readonly onChange: (next: RemoteLayout) => void;
  readonly onGrid: (columns: number, rows: number) => void;
  readonly onDelete: () => void;
}) {
  const [iconsOpen, setIconsOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <Stack gapPx={16}>
      <Text size={14} weight={600}>
        Remote
      </Text>
      <Field label="Name">
        <TextInput
          id="remote-name"
          ariaLabel="Remote name"
          value={remote.name}
          onChange={(name) => onChange({ ...remote, name: name.slice(0, REMOTE_LIMITS.maxName) })}
          style={{
            layout: {
              height: px(34),
              padding: { top: px(0), bottom: px(0), left: px(10), right: px(10) },
            },
            material: new SolidMaterial(colorToken('controlFill')),
            border: { width: 1, color: colorToken('border') },
            corners: corners(10),
            typography: { size: 13, color: colorToken('textPrimary') },
          }}
        />
      </Field>
      <Field label="Icon">
        <Row gapPx={10}>
          <Box
            style={{
              layout: {
                width: px(40),
                height: px(40),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              material: new SolidMaterial(colorToken('controlFill')),
              border: { width: 1, color: colorToken('border') },
              corners: corners(12),
            }}
          >
            <RemoteGlyph name={remote.icon ?? 'tv'} size={20} />
          </Box>
          <Text size={12.5} tone="secondary" style={{ layout: { flexGrow: 1 } }}>
            {remote.icon ?? 'tv'}
          </Text>
          <HausButton
            id="remote-settings-icon"
            variant="plain"
            size="sm"
            onPress={() => setIconsOpen(!iconsOpen)}
          >
            <Text size={12}>{iconsOpen ? 'Hide' : 'Choose'}</Text>
          </HausButton>
        </Row>
        {iconsOpen && (
          <RemoteIconPicker
            value={remote.icon}
            onChange={(icon) => onChange({ ...remote, icon: icon ?? 'tv' })}
          />
        )}
      </Field>
      <Field label="Grid">
        <Stack gapPx={8}>
          <Stepper
            id="remote-columns"
            label="Columns"
            value={remote.columns}
            min={REMOTE_LIMITS.minColumns}
            max={REMOTE_LIMITS.maxColumns}
            onChange={(columns) => onGrid(columns, remote.rows)}
          />
          <Stepper
            id="remote-rows"
            label="Rows"
            value={remote.rows}
            min={REMOTE_LIMITS.minRows}
            max={REMOTE_LIMITS.maxRows}
            onChange={(rows) => onGrid(remote.columns, rows)}
          />
          <Text size={11.5} tone="muted">
            Sets the size of the remote grid, keeping open spacing around keys in the preview.
          </Text>
        </Stack>
      </Field>
      <Field label="IR receiver">
        <HausSelect
          id="remote-device"
          aria-label="IR receiver"
          value={remote.deviceId ?? ANY_DEVICE}
          options={[
            { value: ANY_DEVICE, label: 'Any receiver' },
            ...devices.map((device) => ({ value: device.id, label: device.name })),
          ]}
          onChange={(value) => {
            const { deviceId: _previous, ...rest } = remote;
            onChange(value === ANY_DEVICE ? rest : { ...rest, deviceId: value });
          }}
        />
      </Field>
      <Field label="Physical remote">
        <HausSwitch
          id="remote-listen"
          checked={remote.listen === true}
          label="Run keys from the physical remote"
          description="Scenes and automations run while this Haus desktop app is open. Turn it on in one app only, or each open app will run them."
          onChange={(checked) => {
            const { listen: _previous, ...rest } = remote;
            onChange(checked ? { ...rest, listen: true } : rest);
          }}
        />
      </Field>
      {canDelete && (
        <Row>
          <HausButton
            id="remote-delete"
            variant={confirm ? 'filled' : 'plain'}
            destructive={confirm}
            size="sm"
            onPress={() => (confirm ? onDelete() : setConfirm(true))}
          >
            <UiIcon name="trash-2" size={14} />
            <Text size={12}>{confirm ? 'Confirm delete' : 'Delete remote'}</Text>
          </HausButton>
        </Row>
      )}
    </Stack>
  );
}
