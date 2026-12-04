/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState } from 'react';
import type { EligibleBridgeDevice, HomeKitBridgeSummary } from '@haus/core/transport';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  HausButton,
  HausCode,
  HausSwitch,
  Pressable,
  Row,
  Stack,
  Text,
  TextInput,
  VectorGraphic,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';

export interface HomeKitBridgeQrSvg {
  readonly size: number;
  readonly path: string;
}

const subCardStyle = {
  layout: { width: pct(100), padding: insets(14), gap: px(12) },
  material: new SolidMaterial(colorToken('surface')),
  border: { width: 1, color: colorToken('borderSubtle') },
  corners: corners(14),
};

export function BridgeSetupCard({
  bridge,
  qr,
  busy,
  onResetPairing,
  onClose,
}: {
  readonly bridge: HomeKitBridgeSummary;
  readonly qr?: HomeKitBridgeQrSvg;
  readonly busy?: boolean;
  readonly onResetPairing?: () => void;
  readonly onClose: () => void;
}) {
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <Stack style={subCardStyle} gapPx={12}>
      <Row justify="between" align="center" gapPx={10} wrap>
        <Stack gapPx={2}>
          <Text size={13} weight={600}>
            {bridge.paired ? 'Paired with Apple Home' : `Add “${bridge.name}” to Apple Home`}
          </Text>
          <Text size={11.5} tone="muted">
            {`Port ${bridge.port} · ID ${bridge.username} · ${bridge.devices.length} ${bridge.devices.length === 1 ? 'accessory' : 'accessories'}`}
          </Text>
        </Stack>
        <HausButton variant="plain" size="sm" onPress={onClose}>
          Done
        </HausButton>
      </Row>

      {!bridge.paired && (
        <Row gapPx={16} align="center" wrap>
          {qr && (
            <Box
              style={{
                layout: { width: px(144), height: px(144), flexShrink: 0, overflow: 'hidden' },
                corners: corners(12),
                border: { width: 1, color: colorToken('borderSubtle') },
                material: new SolidMaterial(colorToken('card')),
              }}
            >
              <VectorGraphic
                viewWidth={qr.size}
                viewHeight={qr.size}
                background="white"
                role="img"
                ariaLabel={`Apple Home QR code for ${bridge.name}`}
                shapeRendering="crispEdges"
                style={{ layout: { width: px(144), height: px(144) } }}
                paths={[{ d: qr.path, fill: 'black' }]}
              />
            </Box>
          )}
          <Stack gapPx={8} style={{ layout: { flexGrow: 1, minWidth: px(200) } }}>
            <Text size={12} tone="secondary">
              Open the Apple Home app on your iPhone or iPad, tap + → Add Accessory, and scan this
              QR code or enter the 8-digit setup code below.
            </Text>
            <Row align="center" gapPx={10} wrap>
              <HausCode ariaLabel="Apple Home bridge setup code">{bridge.pin}</HausCode>
              <Text size={11} tone="muted" mono>
                {`Setup ID: ${bridge.setupId}`}
              </Text>
            </Row>
          </Stack>
        </Row>
      )}

      {onResetPairing &&
        (confirmReset ? (
          <Row justify="between" align="center" gapPx={10} wrap>
            <Text size={11.5} tone="muted">
              Resetting generates a new setup PIN and disconnects existing Apple Home controllers.
            </Text>
            <Row gapPx={8}>
              <HausButton
                id={`apple-home-bridge-reset-confirm-${bridge.id}`}
                variant="filled"
                destructive
                size="sm"
                disabled={busy}
                onPress={() => {
                  setConfirmReset(false);
                  onResetPairing();
                }}
              >
                Reset pairing
              </HausButton>
              <HausButton
                variant="plain"
                size="sm"
                disabled={busy}
                onPress={() => setConfirmReset(false)}
              >
                Cancel
              </HausButton>
            </Row>
          </Row>
        ) : (
          <Row justify="start">
            <HausButton
              id={`apple-home-bridge-reset-${bridge.id}`}
              variant="plain"
              size="sm"
              disabled={busy}
              onPress={() => setConfirmReset(true)}
            >
              Reset pairing code
            </HausButton>
          </Row>
        ))}
    </Stack>
  );
}

export function BridgeEditorCard({
  mode,
  bridgeId,
  initialName,
  initialDeviceIds,
  eligibleDevices,
  bridgeNamesById,
  busy,
  onSave,
  onCancel,
}: {
  readonly mode: 'create' | 'edit';
  readonly bridgeId?: string;
  readonly initialName: string;
  readonly initialDeviceIds: readonly string[];
  readonly eligibleDevices: readonly EligibleBridgeDevice[];
  readonly bridgeNamesById: ReadonlyMap<string, string>;
  readonly busy?: boolean;
  readonly onSave: (input: {
    readonly name: string;
    readonly deviceIds: readonly string[];
  }) => void;
  readonly onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initialDeviceIds));

  const filteredDevices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return eligibleDevices;
    return eligibleDevices.filter(
      (dev) =>
        dev.name.toLowerCase().includes(q) ||
        dev.serviceType.toLowerCase().includes(q) ||
        dev.category.toLowerCase().includes(q),
    );
  }, [eligibleDevices, query]);

  const toggleDevice = (deviceId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(deviceId)) next.delete(deviceId);
      else next.add(deviceId);
      return next;
    });
  };

  const canSubmit = name.trim().length > 0 && !busy;

  return (
    <Stack style={subCardStyle} gapPx={12}>
      <Row justify="between" align="center" gapPx={10}>
        <Text size={13.5} weight={600}>
          {mode === 'create' ? 'Create Apple Home bridge' : 'Manage bridge & accessories'}
        </Text>
        <Text size={11.5} tone="muted">
          {`${selected.size} selected`}
        </Text>
      </Row>

      <Stack gapPx={5} style={{ layout: { width: pct(100) } }}>
        <Text size={11.5} weight={500} tone="secondary">
          Bridge name
        </Text>
        <TextInput
          id="apple-home-bridge-name-input"
          value={name}
          placeholder="e.g. Lighting Bridge"
          disabled={busy}
          onChange={setName}
        />
      </Stack>

      {eligibleDevices.length > 5 && (
        <TextInput
          id="apple-home-bridge-device-filter"
          value={query}
          placeholder="Filter compatible accessories…"
          disabled={busy}
          onChange={setQuery}
        />
      )}

      {eligibleDevices.length === 0 ? (
        <Text size={12} tone="muted">
          No bridge-compatible accessories are registered yet. Cameras are paired individually in
          Camera settings.
        </Text>
      ) : (
        <Stack
          gapPx={6}
          style={{ layout: { width: pct(100), maxHeight: px(240), overflowY: 'scroll' } }}
        >
          {filteredDevices.map((device) => {
            const isChecked = selected.has(device.id);
            const otherBridgeName =
              device.bridgedByBridgeId && device.bridgedByBridgeId !== bridgeId
                ? bridgeNamesById.get(device.bridgedByBridgeId)
                : undefined;
            return (
              <Pressable
                key={device.id}
                id={`apple-home-bridge-device-${device.id}`}
                disabled={busy}
                onActivate={() => toggleDevice(device.id)}
                style={{
                  layout: {
                    direction: 'row',
                    alignItems: 'center',
                    justifyContent: 'between',
                    width: pct(100),
                    padding: insets(8, 10),
                    gap: px(10),
                  },
                  material: new SolidMaterial(colorToken(isChecked ? 'surfaceSecondary' : 'card')),
                  border: { width: 1, color: colorToken('borderSubtle') },
                  corners: corners(10),
                }}
              >
                <Stack gapPx={2} style={{ layout: { flexGrow: 1 }, pointerEvents: 'none' }}>
                  <Text size={12.5} weight={500}>
                    {device.name}
                  </Text>
                  <Text size={11} tone="muted">
                    {otherBridgeName
                      ? `${device.serviceType} · Moves from ${otherBridgeName}`
                      : `${device.serviceType} · ${device.characteristicCount} HAP ${device.characteristicCount === 1 ? 'characteristic' : 'characteristics'}`}
                  </Text>
                </Stack>
                <HausSwitch
                  aria-label={`Include ${device.name}`}
                  checked={isChecked}
                  disabled={busy}
                  onChange={() => toggleDevice(device.id)}
                />
              </Pressable>
            );
          })}
        </Stack>
      )}

      <Row justify="between" align="center" gapPx={8} wrap>
        <Row gapPx={8}>
          {eligibleDevices.length > 0 && (
            <HausButton
              variant="plain"
              size="sm"
              disabled={busy}
              onPress={() =>
                setSelected(
                  selected.size === filteredDevices.length
                    ? new Set()
                    : new Set(filteredDevices.map((d) => d.id)),
                )
              }
            >
              {selected.size === filteredDevices.length ? 'Clear selection' : 'Select all'}
            </HausButton>
          )}
        </Row>
        <Row gapPx={8}>
          <HausButton variant="plain" size="sm" disabled={busy} onPress={onCancel}>
            Cancel
          </HausButton>
          <HausButton
            id="apple-home-bridge-save"
            size="sm"
            disabled={!canSubmit}
            onPress={() => onSave({ name: name.trim(), deviceIds: [...selected] })}
          >
            <UiIcon name="check" size={14} />
            {mode === 'create' ? 'Create bridge' : 'Save changes'}
          </HausButton>
        </Row>
      </Row>
    </Stack>
  );
}
