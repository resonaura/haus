/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState, type ReactNode } from 'react';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  HausButton,
  HausSegmentedControl,
  HausSwitch,
  Row,
  ScrollView,
  Select,
  Stack,
  Text,
  TextInput,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
export { DeviceHistoryPanel, type HistoryEntityOption } from './history-panel.js';

export type DeviceDetailTabKey = 'controls' | 'history' | 'details' | 'settings';

export interface SecondaryEntityControlItem {
  readonly id: string;
  readonly label: string;
  readonly kind: 'switch' | 'button' | 'select' | 'readonly';
  readonly valueText: string;
  readonly checked?: boolean;
  readonly options?: readonly string[];
}

export function DeviceDetailsTab({
  metadata,
  secondaryEntities,
  disabled,
  onToggleSecondary,
  onPressSecondary,
  onSelectSecondary,
}: {
  readonly metadata: readonly {
    readonly label: string;
    readonly value: string;
    readonly mono?: boolean;
  }[];
  readonly secondaryEntities: readonly SecondaryEntityControlItem[];
  readonly disabled: boolean;
  readonly onToggleSecondary: (id: string) => void;
  readonly onPressSecondary: (id: string) => void;
  readonly onSelectSecondary: (id: string, option: string) => void;
}) {
  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <Stack
        gapPx={8}
        style={{
          layout: { padding: insets(12) },
          material: new SolidMaterial(colorToken('surface')),
          border: { width: 1, color: colorToken('border') },
          corners: corners(14),
        }}
      >
        <Text size={12} weight={600}>
          About this accessory
        </Text>
        {metadata.map((row) => (
          <Row
            key={row.label}
            justify="between"
            align="center"
            gapPx={10}
            style={{ layout: { width: pct(100) } }}
          >
            <Text size={12} tone="muted">
              {row.label}
            </Text>
            <Text size={12} mono={row.mono} weight={500}>
              {row.value}
            </Text>
          </Row>
        ))}
      </Stack>

      {secondaryEntities.length > 0 && (
        <Stack gapPx={8}>
          <Text size={12} weight={600}>
            Additional controls
          </Text>
          {secondaryEntities.map((item) => (
            <Row
              key={item.id}
              justify="between"
              align="center"
              gapPx={10}
              style={{
                layout: { width: pct(100), padding: insets(8, 12) },
                material: new SolidMaterial(colorToken('surface')),
                border: { width: 1, color: colorToken('border') },
                corners: corners(12),
              }}
            >
              <Stack gapPx={1} style={{ layout: { minWidth: px(0), flexGrow: 1 } }}>
                <Text size={12} weight={500}>
                  {item.label}
                </Text>
                <Text size={10} tone="muted" mono>
                  {item.id}
                </Text>
              </Stack>
              {item.kind === 'switch' ? (
                <HausSwitch
                  checked={Boolean(item.checked)}
                  disabled={disabled}
                  onChange={() => onToggleSecondary(item.id)}
                />
              ) : item.kind === 'button' ? (
                <HausButton
                  size="sm"
                  variant="plain"
                  disabled={disabled}
                  onPress={() => onPressSecondary(item.id)}
                >
                  Run
                </HausButton>
              ) : item.kind === 'select' && item.options?.length ? (
                <Box style={{ layout: { minWidth: px(120) } }}>
                  <Select
                    value={item.valueText}
                    disabled={disabled}
                    items={item.options.map((opt) => ({ value: opt, label: opt }))}
                    onChange={(next) => onSelectSecondary(item.id, next)}
                  />
                </Box>
              ) : (
                <Text size={12} tone="muted">
                  {item.valueText}
                </Text>
              )}
            </Row>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

export function DeviceSettingsTab({
  initialName,
  initialAreaId,
  areas,
  hiddenHome,
  hiddenApp,
  canEdit,
  demo,
  onToggleHomeVisibility,
  onToggleAppVisibility,
  onRename,
  onMoveRoom,
}: {
  readonly initialName: string;
  readonly initialAreaId: string;
  readonly areas: readonly { readonly id: string; readonly name: string }[];
  readonly hiddenHome: boolean;
  readonly hiddenApp: boolean;
  readonly canEdit: boolean;
  readonly demo?: boolean;
  readonly onToggleHomeVisibility: () => void;
  readonly onToggleAppVisibility: () => void;
  readonly onRename: (name: string) => void;
  readonly onMoveRoom: (areaId: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const [areaId, setAreaId] = useState(initialAreaId);

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <Stack
        gapPx={10}
        style={{
          layout: { padding: insets(12) },
          material: new SolidMaterial(colorToken('surface')),
          border: { width: 1, color: colorToken('border') },
          corners: corners(14),
        }}
      >
        <Text size={12} weight={600}>
          Visibility
        </Text>
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Row align="center" gapPx={8}>
            <UiIcon name={hiddenHome ? 'eye' : 'eye-off'} size={16} />
            <Stack gapPx={1}>
              <Text size={12} weight={600}>
                Home view
              </Text>
              <Text size={11} tone="muted">
                {hiddenHome ? 'Hidden on Home' : 'Shown on Home'}
              </Text>
            </Stack>
          </Row>
          <HausButton
            id="device-toggle-home"
            size="sm"
            variant="plain"
            onPress={onToggleHomeVisibility}
          >
            {hiddenHome ? 'Show on Home' : 'Hide from Home view'}
          </HausButton>
        </Row>
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Row align="center" gapPx={8}>
            <UiIcon name={hiddenApp ? 'eye' : 'eye-off'} size={16} />
            <Stack gapPx={1}>
              <Text size={12} weight={600}>
                Haus app
              </Text>
              <Text size={11} tone="muted">
                {hiddenApp ? 'In Hidden' : 'Shown throughout the app'}
              </Text>
            </Stack>
          </Row>
          <HausButton
            id="device-toggle-app"
            size="sm"
            variant="plain"
            onPress={onToggleAppVisibility}
          >
            {hiddenApp ? 'Restore to app' : 'Hide from app'}
          </HausButton>
        </Row>
      </Stack>

      <Stack gapPx={8}>
        <Text size={12} weight={600}>
          Accessory name
        </Text>
        <Row gapPx={8} align="center" style={{ layout: { width: pct(100) } }}>
          <Box style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <TextInput
              id="device-rename-input"
              ariaLabel="Accessory name"
              value={name}
              maxLength={120}
              disabled={!canEdit}
              onChange={setName}
              style={{
                layout: { height: px(34), width: pct(100), padding: insets(6, 10) },
                material: new SolidMaterial(colorToken('surface')),
              }}
            />
          </Box>
          <HausButton
            id="device-rename-save"
            size="sm"
            variant="plain"
            disabled={!canEdit || !name.trim() || name.trim() === initialName}
            onPress={() => onRename(name.trim())}
          >
            Save name
          </HausButton>
        </Row>
      </Stack>

      <Stack gapPx={8}>
        <Text size={12} weight={600}>
          Room
        </Text>
        <Row gapPx={8} align="center" style={{ layout: { width: pct(100) } }}>
          <Box style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Select
              id="device-room-select"
              aria-label="Room"
              value={areaId}
              disabled={!canEdit}
              items={[
                { value: '', label: 'Unassigned' },
                ...areas.map((area) => ({ value: area.id, label: area.name })),
              ]}
              onChange={setAreaId}
            />
          </Box>
          <HausButton
            id="device-move-room-save"
            size="sm"
            variant="plain"
            disabled={!canEdit || areaId === initialAreaId}
            onPress={() => onMoveRoom(areaId)}
          >
            Move to room
          </HausButton>
        </Row>
      </Stack>

      <Text size={11} tone="muted">
        {demo
          ? 'Room and name changes stay in this sample home.'
          : 'Room and name changes sync across your home.'}
        {!canEdit && ' An administrator account is required to edit them.'}
      </Text>
    </Stack>
  );
}

export function DeviceDetailTabs({
  activeTab,
  onSelectTab,
  scrollControls = true,
  controls,
  history,
  details,
  settings,
}: {
  readonly activeTab: DeviceDetailTabKey;
  readonly onSelectTab: (tab: DeviceDetailTabKey) => void;
  readonly scrollControls?: boolean;
  readonly controls: ReactNode;
  readonly history: ReactNode;
  readonly details: ReactNode;
  readonly settings: ReactNode;
}) {
  const activeBody =
    activeTab === 'controls'
      ? controls
      : activeTab === 'history'
        ? history
        : activeTab === 'details'
          ? details
          : settings;

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <HausSegmentedControl<DeviceDetailTabKey>
        id="device-detail-tabs"
        aria-label="Device sections"
        value={activeTab}
        options={[
          { value: 'controls', label: 'Controls' },
          { value: 'history', label: 'History' },
          { value: 'details', label: 'Details' },
          { value: 'settings', label: 'Settings' },
        ]}
        onChange={onSelectTab}
      />
      {activeTab === 'controls' && !scrollControls ? (
        <Box
          style={{
            layout: { width: pct(100), minHeight: px(0), direction: 'column', gap: px(12) },
          }}
        >
          {activeBody}
        </Box>
      ) : (
        <ScrollView
          orientation="vertical"
          style={{
            layout: { maxHeight: px(460), minHeight: px(0), direction: 'column', gap: px(12) },
          }}
        >
          {activeBody}
        </ScrollView>
      )}
    </Stack>
  );
}
