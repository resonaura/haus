/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  MEDIA_PROTOCOL_CAPABILITIES,
  type MediaDeviceCategory,
  type MediaProtocolId,
  type PhysicalMediaDevice,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, Pressable, Row, SelectInput, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import type { UiIconName } from '../icons.js';
import { MediaVolumeSlider } from './volume.js';

export function mediaCategoryIcon(category: MediaDeviceCategory): UiIconName {
  switch (category) {
    case 'tv':
    case 'display':
      return 'tv';
    case 'receiver':
    case 'soundbar':
      return 'sliders-horizontal';
    case 'hub':
      return 'server';
    case 'computer':
      return 'laptop';
    case 'camera':
      return 'camera';
    default:
      return 'speaker';
  }
}

export interface MediaDestinationRowProps {
  readonly idPrefix: string;
  readonly device: PhysicalMediaDevice;
  readonly selected: boolean;
  readonly isNearby: boolean;
  readonly nearbyNeedsConsent: boolean;
  readonly volumePct?: number;
  readonly protocolExpanded: boolean;
  readonly onToggle: () => void;
  readonly onToggleProtocolExpand: () => void;
  readonly onVolume?: (volumePct: number) => void;
  readonly onOverrideProtocol?: (protocol: MediaProtocolId | undefined) => void;
  readonly onAuthorizeNearby?: () => void;
}

export function MediaDestinationRow({
  idPrefix,
  device,
  selected,
  isNearby,
  nearbyNeedsConsent,
  volumePct,
  protocolExpanded,
  onToggle,
  onToggleProtocolExpand,
  onVolume,
  onOverrideProtocol,
  onAuthorizeNearby,
}: MediaDestinationRowProps) {
  const activeProto = device.protocolOverride ?? device.preferredProtocol;
  const protoLabel = activeProto ? MEDIA_PROTOCOL_CAPABILITIES[activeProto].label : undefined;
  const multiProtocol = device.endpoints.length > 1;
  const toggleDisabled = !device.available && !selected;
  const handleToggle = () => {
    if (nearbyNeedsConsent && onAuthorizeNearby) onAuthorizeNearby();
    onToggle();
  };

  return (
    <Stack
      gapPx={8}
      style={{
        layout: { width: pct(100), padding: insets(10, 12) },
        material: new SolidMaterial(
          selected ? rgba(48, 209, 88, 0.12) : colorToken('surfaceSecondary'),
        ),
        border: {
          width: 1,
          color: selected ? rgba(48, 209, 88, 0.38) : colorToken('borderSubtle'),
        },
        corners: corners(14),
      }}
    >
      <Row justify="between" align="center" gapPx={10} style={{ layout: { width: pct(100) } }}>
        <Pressable
          id={`${idPrefix}-device-${device.id}`}
          role="checkbox"
          ariaChecked={selected}
          ariaLabel={`${device.name}${device.roomName ? `, ${device.roomName}` : ''}${!device.available ? ', offline' : ''}`}
          disabled={toggleDisabled}
          onActivate={handleToggle}
          style={{
            layout: {
              display: 'flex',
              direction: 'row',
              alignItems: 'center',
              gap: px(10),
              flexGrow: 1,
              minWidth: px(0),
            },
            opacity: toggleDisabled ? 0.5 : 1,
          }}
        >
          <Box
            style={{
              pointerEvents: 'none',
              layout: {
                width: px(34),
                height: px(34),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              corners: corners(999, 'round'),
              material: new SolidMaterial(
                selected ? rgba(48, 209, 88, 0.24) : colorToken('surface'),
              ),
            }}
          >
            <UiIcon name={mediaCategoryIcon(device.category)} size={16} />
          </Box>
          <Stack
            gapPx={2}
            style={{
              pointerEvents: 'none',
              layout: { minWidth: px(0), flexGrow: 1, flexShrink: 1 },
            }}
          >
            <Text size={13} weight={600}>
              {device.name}
            </Text>
            <Text size={11} tone="muted">
              {!device.available
                ? 'Offline'
                : isNearby
                  ? `On this network · ${protoLabel ?? 'Direct'}`
                  : `${device.roomName ?? 'Home'}${protoLabel ? ` · ${protoLabel}` : ''}`}
            </Text>
          </Stack>
        </Pressable>

        <Row align="center" gapPx={6}>
          {multiProtocol && onOverrideProtocol && (
            <Pressable
              id={`${idPrefix}-proto-toggle-${device.id}`}
              ariaLabel={`Connection options for ${device.name}`}
              onActivate={onToggleProtocolExpand}
              style={{
                layout: { padding: insets(4, 7) },
                corners: corners(8),
                material: new SolidMaterial(colorToken('surface')),
              }}
            >
              <Text size={10} tone="muted">
                {device.endpoints.length} paths
              </Text>
            </Pressable>
          )}
          <Pressable
            id={`${idPrefix}-check-${device.id}`}
            role="checkbox"
            ariaChecked={selected}
            ariaLabel={`${selected ? 'Disconnect' : 'Select'} ${device.name}`}
            disabled={toggleDisabled}
            onActivate={handleToggle}
            style={{
              layout: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: px(26),
                height: px(26),
              },
              corners: corners(999, 'round'),
              material: new SolidMaterial(
                selected ? rgba(48, 209, 88, 0.9) : colorToken('surface'),
              ),
              border: {
                width: 1,
                color: selected ? rgba(48, 209, 88, 0.95) : colorToken('border'),
              },
              opacity: toggleDisabled ? 0.5 : 1,
            }}
          >
            {selected && (
              <Box style={{ pointerEvents: 'none' }}>
                <UiIcon name="check" size={14} color="#ffffff" />
              </Box>
            )}
          </Pressable>
        </Row>
      </Row>

      {selected && onVolume && (
        <MediaVolumeSlider
          id={`${idPrefix}-vol-${device.id}`}
          label="Speaker volume"
          volumePct={volumePct}
          size="sm"
          onVolume={onVolume}
        />
      )}

      {protocolExpanded && onOverrideProtocol && (
        <Stack gapPx={4} style={{ layout: { width: pct(100), padding: insets(4, 0, 0, 0) } }}>
          <Text size={10.5} tone="muted">
            Protocol path (Automatic chooses lowest-latency lossless support)
          </Text>
          <SelectInput
            id={`${idPrefix}-proto-select-${device.id}`}
            ariaLabel={`Protocol override for ${device.name}`}
            value={device.protocolOverride ?? 'auto'}
            options={[
              { value: 'auto', label: `Automatic (${protoLabel ?? 'Best available'})` },
              ...device.endpoints.map((ep) => ({
                value: ep.protocol,
                label: `${MEDIA_PROTOCOL_CAPABILITIES[ep.protocol].label}${ep.bridge ? ` via ${ep.bridge.bridgeName ?? ep.bridge.kind}` : ''}`,
              })),
            ]}
            onChange={(val) =>
              onOverrideProtocol(val === 'auto' ? undefined : (val as MediaProtocolId))
            }
          />
        </Stack>
      )}
    </Stack>
  );
}
