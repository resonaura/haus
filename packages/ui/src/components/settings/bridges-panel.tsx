/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState } from 'react';
import type {
  BridgeSuggestion,
  EligibleBridgeDevice,
  HomeKitBridgeSummary,
} from '@haus/core/transport';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  Divider,
  HausButton,
  Heading,
  Pressable,
  Row,
  Stack,
  Text,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { BridgeEditorCard, BridgeSetupCard, type HomeKitBridgeQrSvg } from './bridge-editor.js';

export type { HomeKitBridgeQrSvg } from './bridge-editor.js';

export interface BridgeSuggestionsPanelProps {
  readonly status: 'loading' | 'loaded' | 'failed';
  readonly bridges?: readonly HomeKitBridgeSummary[];
  readonly eligibleDevices?: readonly EligibleBridgeDevice[];
  readonly suggestions: readonly BridgeSuggestion[];
  readonly busy?: boolean;
  readonly error?: string;
  readonly encodeQr?: (setupUri: string) => HomeKitBridgeQrSvg | undefined;
  readonly onRetry?: () => void;
  readonly onCreateBridge?: (input: {
    readonly name: string;
    readonly deviceIds: readonly string[];
  }) => Promise<HomeKitBridgeSummary | void> | void;
  readonly onUpdateBridge?: (
    bridgeId: string,
    patch: { readonly name?: string; readonly deviceIds?: readonly string[] },
  ) => Promise<HomeKitBridgeSummary | void> | void;
  readonly onResetBridge?: (bridgeId: string) => Promise<HomeKitBridgeSummary | void> | void;
  readonly onDeleteBridge?: (bridgeId: string) => Promise<void> | void;
}

const cardStyle = {
  layout: { width: pct(100), padding: insets(20), gap: px(12) },
  material: new SolidMaterial(colorToken('card')),
  border: { width: 1, color: colorToken('border') },
  corners: corners(24),
};

const iconBadgeStyle = {
  layout: {
    width: px(42),
    height: px(42),
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    flexShrink: 0,
  },
  material: new SolidMaterial(colorToken('surfaceSecondary')),
  border: { width: 1, color: colorToken('borderSubtle') },
  corners: corners(14),
};

const bridgeRowCardStyle = {
  layout: { width: pct(100), padding: insets(14, 16), gap: px(10) },
  material: new SolidMaterial(colorToken('surfaceSecondary')),
  border: { width: 1, color: colorToken('borderSubtle') },
  corners: corners(16),
};

const disclosureTriggerStyle = {
  layout: {
    direction: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'between' as const,
    flexGrow: 1,
    padding: insets(10, 12),
    gap: px(10),
  },
  material: new SolidMaterial(colorToken('surfaceSecondary')),
  border: { width: 1, color: colorToken('borderSubtle') },
  corners: corners(12),
  states: { hover: { material: new SolidMaterial(colorToken('surfaceHover')) } },
};

export function BridgeSuggestionsPanel({
  status,
  bridges = [],
  eligibleDevices = [],
  suggestions,
  busy = false,
  error,
  encodeQr,
  onRetry,
  onCreateBridge,
  onUpdateBridge,
  onResetBridge,
  onDeleteBridge,
}: BridgeSuggestionsPanelProps) {
  const [expandedSuggestions, setExpandedSuggestions] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [creating, setCreating] = useState<{
    readonly name: string;
    readonly deviceIds: readonly string[];
  } | null>(null);
  const [activeSetupBridgeId, setActiveSetupBridgeId] = useState<string | null>(null);
  const [editingBridgeId, setEditingBridgeId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const bridgeNamesById = useMemo(
    () => new Map(bridges.map((bridge) => [bridge.id, bridge.name])),
    [bridges],
  );

  const toggleSuggestion = (name: string) => {
    setExpandedSuggestions((previous) => {
      const next = new Set(previous);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleCreate = async (input: {
    readonly name: string;
    readonly deviceIds: readonly string[];
  }) => {
    if (!onCreateBridge) return;
    const created = await onCreateBridge(input);
    setCreating(null);
    if (created && typeof created === 'object' && 'id' in created) {
      setActiveSetupBridgeId(created.id);
    }
  };

  return (
    <Stack style={cardStyle} gapPx={14}>
      <Row justify="between" align="center" gapPx={12} wrap>
        <Row gapPx={14} align="center">
          <Box style={iconBadgeStyle}>
            <UiIcon name="house" size={21} />
          </Box>
          <Stack gapPx={2}>
            <Heading id="apple-home-settings" level={2} size={17}>
              Apple Home
            </Heading>
            <Text size={12} tone="muted">
              Create and manage accessory bridges for the Apple Home app.
            </Text>
          </Stack>
        </Row>
        {status === 'loaded' && onCreateBridge && !creating && (
          <HausButton
            id="apple-home-new-bridge"
            variant="plain"
            size="sm"
            disabled={busy}
            onPress={() => {
              setEditingBridgeId(null);
              setCreating({ name: '', deviceIds: [] });
            }}
          >
            <UiIcon name="plus" size={14} />
            New bridge
          </HausButton>
        )}
      </Row>

      <Divider />

      {error && (
        <Text size={12} tone="critical">
          {error}
        </Text>
      )}

      {status === 'loading' && (
        <Text size={12.5} tone="muted">
          Loading Apple Home bridges…
        </Text>
      )}

      {status === 'failed' && (
        <Row justify="between" align="center" gapPx={12} wrap>
          <Text size={12.5} tone="critical">
            Couldn’t load Apple Home bridges.
          </Text>
          {onRetry && (
            <HausButton id="apple-home-bridges-retry" variant="plain" size="sm" onPress={onRetry}>
              Retry
            </HausButton>
          )}
        </Row>
      )}

      {status === 'loaded' && (
        <Stack gapPx={14} style={{ layout: { width: pct(100) } }}>
          {creating && onCreateBridge && (
            <BridgeEditorCard
              mode="create"
              initialName={creating.name}
              initialDeviceIds={creating.deviceIds}
              eligibleDevices={eligibleDevices}
              bridgeNamesById={bridgeNamesById}
              busy={busy}
              onSave={(payload) => void handleCreate(payload)}
              onCancel={() => setCreating(null)}
            />
          )}

          {bridges.length > 0 && (
            <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
              <Text size={11.5} weight={600} tone="muted">
                Active bridges
              </Text>
              {bridges.map((bridge) => {
                const isSetupOpen = activeSetupBridgeId === bridge.id;
                const isEditing = editingBridgeId === bridge.id;
                const isConfirmingDelete = confirmDeleteId === bridge.id;
                return (
                  <Stack key={bridge.id} style={bridgeRowCardStyle} gapPx={10}>
                    <Row justify="between" align="center" gapPx={10} wrap>
                      <Stack gapPx={2}>
                        <Row align="center" gapPx={8}>
                          <Text size={13.5} weight={600}>
                            {bridge.name}
                          </Text>
                          <Text size={11} tone={bridge.paired ? 'secondary' : 'muted'}>
                            {bridge.paired ? '● Paired' : '○ Ready to pair'}
                          </Text>
                        </Row>
                        <Text size={11.5} tone="muted">
                          {`${bridge.devices.length} ${bridge.devices.length === 1 ? 'accessory' : 'accessories'} · Port ${bridge.port}`}
                        </Text>
                      </Stack>
                      <Row gapPx={6} wrap>
                        <HausButton
                          id={`apple-home-bridge-pair-${bridge.id}`}
                          variant={isSetupOpen ? 'filled' : 'plain'}
                          size="sm"
                          disabled={busy}
                          onPress={() => {
                            setEditingBridgeId(null);
                            setConfirmDeleteId(null);
                            setActiveSetupBridgeId(isSetupOpen ? null : bridge.id);
                          }}
                        >
                          <UiIcon name="qr-code" size={14} />
                          {bridge.paired ? 'Pairing info' : 'Pair'}
                        </HausButton>
                        {onUpdateBridge && (
                          <HausButton
                            id={`apple-home-bridge-edit-${bridge.id}`}
                            variant={isEditing ? 'filled' : 'plain'}
                            size="sm"
                            disabled={busy}
                            onPress={() => {
                              setActiveSetupBridgeId(null);
                              setConfirmDeleteId(null);
                              setEditingBridgeId(isEditing ? null : bridge.id);
                            }}
                          >
                            Accessories
                          </HausButton>
                        )}
                        {onDeleteBridge && !isConfirmingDelete && (
                          <HausButton
                            id={`apple-home-bridge-delete-${bridge.id}`}
                            variant="plain"
                            size="sm"
                            disabled={busy}
                            onPress={() => {
                              setActiveSetupBridgeId(null);
                              setEditingBridgeId(null);
                              setConfirmDeleteId(bridge.id);
                            }}
                          >
                            Remove
                          </HausButton>
                        )}
                      </Row>
                    </Row>

                    {isConfirmingDelete && onDeleteBridge && (
                      <Row justify="between" align="center" gapPx={10} wrap>
                        <Text size={11.5} tone="muted">
                          {`Remove “${bridge.name}”? Its accessories will stay in Haus and can be added to another bridge.`}
                        </Text>
                        <Row gapPx={8}>
                          <HausButton
                            id={`apple-home-bridge-delete-confirm-${bridge.id}`}
                            variant="filled"
                            destructive
                            size="sm"
                            disabled={busy}
                            onPress={() => {
                              setConfirmDeleteId(null);
                              void onDeleteBridge(bridge.id);
                            }}
                          >
                            Remove bridge
                          </HausButton>
                          <HausButton
                            variant="plain"
                            size="sm"
                            disabled={busy}
                            onPress={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </HausButton>
                        </Row>
                      </Row>
                    )}

                    {isSetupOpen && (
                      <BridgeSetupCard
                        bridge={bridge}
                        qr={encodeQr?.(bridge.setupUri)}
                        busy={busy}
                        onResetPairing={
                          onResetBridge ? () => void onResetBridge(bridge.id) : undefined
                        }
                        onClose={() => setActiveSetupBridgeId(null)}
                      />
                    )}

                    {isEditing && onUpdateBridge && (
                      <BridgeEditorCard
                        mode="edit"
                        bridgeId={bridge.id}
                        initialName={bridge.name}
                        initialDeviceIds={bridge.devices.map((d) => d.id)}
                        eligibleDevices={eligibleDevices}
                        bridgeNamesById={bridgeNamesById}
                        busy={busy}
                        onSave={(patch) => {
                          setEditingBridgeId(null);
                          void onUpdateBridge(bridge.id, patch);
                        }}
                        onCancel={() => setEditingBridgeId(null)}
                      />
                    )}
                  </Stack>
                );
              })}
            </Stack>
          )}

          {suggestions.length > 0 && (
            <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
              <Text size={11.5} weight={600} tone="muted">
                Suggested bridges
              </Text>
              {suggestions.map((group, index) => {
                const isOpen = expandedSuggestions.has(group.name);
                return (
                  <Stack key={group.name} gapPx={6} style={{ layout: { width: pct(100) } }}>
                    <Row gapPx={8} align="center" style={{ layout: { width: pct(100) } }}>
                      <Pressable
                        id={`apple-home-bridge-${index}`}
                        ariaExpanded={isOpen}
                        style={disclosureTriggerStyle}
                        onActivate={() => toggleSuggestion(group.name)}
                      >
                        <Text size={13} weight={600}>
                          {`${group.name} · ${group.devices.length} accessories`}
                        </Text>
                        <UiIcon name={isOpen ? 'chevron-down' : 'chevron-right'} size={15} />
                      </Pressable>
                      {onCreateBridge && (
                        <HausButton
                          id={`apple-home-create-suggested-${index}`}
                          variant="plain"
                          size="sm"
                          disabled={busy}
                          onPress={() =>
                            void handleCreate({
                              name: group.name,
                              deviceIds: group.devices.map((d) => d.id),
                            })
                          }
                        >
                          Create bridge
                        </HausButton>
                      )}
                    </Row>
                    {isOpen && (
                      <Stack
                        gapPx={6}
                        style={{
                          layout: { width: pct(100), padding: insets(8, 14, 10, 14) },
                          material: new SolidMaterial(colorToken('surface')),
                          border: { width: 1, color: colorToken('borderSubtle') },
                          corners: corners(10),
                        }}
                      >
                        {group.devices.map((device) => (
                          <Text key={device.id} size={12.5} tone="secondary">
                            {device.name}
                          </Text>
                        ))}
                      </Stack>
                    )}
                  </Stack>
                );
              })}
            </Stack>
          )}

          {bridges.length === 0 && suggestions.length === 0 && !creating && (
            <Text size={12.5} tone="muted">
              No groups of compatible devices yet. Add Zigbee, Matter, or LAN accessories to publish
              them to Apple Home.
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}
