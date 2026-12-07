/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  MEDIA_PROTOCOL_CAPABILITIES,
  resolveDeviceChannelCapability,
  type DeviceAudioProfile,
  type DeviceChannelMode,
  type MediaDeviceCategory,
  type MediaProtocolId,
  type PhysicalMediaDevice,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, Pressable, Row, Select, Stack, Text } from '../../primitives/index.js';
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
  readonly deviceProfile?: DeviceAudioProfile;
  readonly selected: boolean;
  readonly isNearby: boolean;
  readonly nearbyNeedsConsent: boolean;
  readonly volumePct?: number;
  readonly protocolExpanded: boolean;
  readonly onToggle: () => void;
  readonly onToggleProtocolExpand: () => void;
  readonly onVolume?: (volumePct: number) => void;
  readonly onOverrideProtocol?: (protocol: MediaProtocolId | undefined) => void;
  readonly onSaveDeviceProfile?: (profile: DeviceAudioProfile) => void;
  readonly onTestSound?: () => void;
  readonly onAuthorizeNearby?: () => void;
}

export function MediaDestinationRow({
  idPrefix,
  device,
  deviceProfile,
  selected,
  isNearby,
  nearbyNeedsConsent,
  volumePct,
  protocolExpanded,
  onToggle,
  onToggleProtocolExpand,
  onVolume,
  onOverrideProtocol,
  onSaveDeviceProfile,
  onTestSound,
  onAuthorizeNearby,
}: MediaDestinationRowProps) {
  const activeProto = device.protocolOverride ?? device.preferredProtocol;
  const protoLabel = activeProto ? MEDIA_PROTOCOL_CAPABILITIES[activeProto].label : undefined;
  const multiProtocol = device.endpoints.length > 1;
  const canConfigure =
    Boolean(onSaveDeviceProfile) || (multiProtocol && Boolean(onOverrideProtocol));
  const toggleDisabled = !device.available && !selected;
  const cap = resolveDeviceChannelCapability(device, deviceProfile);
  const channelBadge =
    cap.effectiveMode === 'mono'
      ? 'Mono'
      : cap.effectiveMode === 'multichannel'
        ? `${cap.effectiveChannels} ch`
        : 'Stereo';

  const handleToggle = () => {
    if (nearbyNeedsConsent && onAuthorizeNearby) onAuthorizeNearby();
    onToggle();
  };

  return (
    <Stack
      gapPx={6}
      style={{
        layout: { width: pct(100), padding: insets(8, 10) },
        material: new SolidMaterial(
          selected ? rgba(48, 209, 88, 0.12) : colorToken('surfaceSecondary'),
        ),
        border: {
          width: 1,
          color: selected ? rgba(48, 209, 88, 0.38) : colorToken('borderSubtle'),
        },
        corners: corners(12),
      }}
    >
      <Row justify="between" align="center" gapPx={8} style={{ layout: { width: pct(100) } }}>
        <Pressable
          id={`${idPrefix}-device-${device.id}`}
          role="checkbox"
          ariaChecked={selected}
          ariaLabel={`${device.name}${device.roomName ? `, ${device.roomName}` : ''}, ${channelBadge}${!device.available ? ', offline' : ''}`}
          disabled={toggleDisabled}
          onActivate={handleToggle}
          style={{
            layout: {
              display: 'flex',
              direction: 'row',
              alignItems: 'center',
              gap: px(8),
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
                width: px(30),
                height: px(30),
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
            <UiIcon name={mediaCategoryIcon(device.category)} size={14} />
          </Box>
          <Stack
            gapPx={1}
            style={{
              pointerEvents: 'none',
              layout: { minWidth: px(0), flexGrow: 1, flexShrink: 1 },
            }}
          >
            <Text size={12.5} weight={600}>
              {device.name}
            </Text>
            <Text size={10.5} tone="muted">
              {!device.available
                ? `Offline · Selected · ${channelBadge}`
                : isNearby
                  ? `Nearby · ${protoLabel ?? 'Direct'} · ${channelBadge}`
                  : `${protoLabel ?? 'Haus Audio'} · ${channelBadge}`}
            </Text>
          </Stack>
        </Pressable>

        <Row align="center" gapPx={5}>
          {device.available && device.supportsSpeaker && onTestSound && (
            <Pressable
              id={`${idPrefix}-test-${device.id}`}
              ariaLabel={`Test sound on ${device.name}`}
              onActivate={onTestSound}
              style={{
                layout: { padding: insets(3, 7) },
                corners: corners(7),
                material: new SolidMaterial(colorToken('surface')),
                border: { width: 1, color: colorToken('borderSubtle') },
              }}
            >
              <Text size={10} weight={500} tone="muted">
                Test
              </Text>
            </Pressable>
          )}
          {canConfigure && (
            <Pressable
              id={`${idPrefix}-proto-toggle-${device.id}`}
              ariaLabel={`Audio & connection options for ${device.name}`}
              onActivate={onToggleProtocolExpand}
              style={{
                layout: { padding: insets(3, 7) },
                corners: corners(7),
                material: new SolidMaterial(colorToken('surface')),
                border: { width: 1, color: colorToken('borderSubtle') },
              }}
            >
              <Text size={10} tone="muted">
                {multiProtocol ? `${channelBadge} · ${device.endpoints.length}` : channelBadge}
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
                width: px(22),
                height: px(22),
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
                <UiIcon name="check" size={12} color="#ffffff" />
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

      {protocolExpanded && (
        <Stack gapPx={8} style={{ layout: { width: pct(100), padding: insets(4, 0, 0, 0) } }}>
          {onSaveDeviceProfile && (
            <Stack gapPx={4} style={{ layout: { width: pct(100) } }}>
              <Text size={10.5} tone="muted">
                {`Channel mode (stored on Hub) · ${cap.reason}`}
              </Text>
              <Select
                id={`${idPrefix}-channel-mode-${device.id}`}
                aria-label={`Channel mode for ${device.name}`}
                value={deviceProfile?.channelMode ?? 'auto'}
                items={[
                  {
                    value: 'auto',
                    label: `Automatic (${cap.inferredDefaultMode === 'mono' ? 'Mono 1ch' : cap.inferredDefaultMode === 'multichannel' ? `Multichannel ${cap.inferredDefaultChannels}ch` : 'Stereo 2ch'})`,
                  },
                  { value: 'mono', label: 'Mono (1 ch)' },
                  { value: 'stereo', label: 'Stereo (2 ch)' },
                  { value: 'multichannel', label: 'Multichannel (4+ ch)' },
                ]}
                onChange={(mode) =>
                  onSaveDeviceProfile({
                    ...(deviceProfile ?? { deviceId: device.id }),
                    deviceId: device.id,
                    channelMode: mode as DeviceChannelMode,
                    ...(mode === 'mono'
                      ? { channelCount: 1 }
                      : mode === 'stereo'
                        ? { channelCount: 2 }
                        : mode === 'multichannel'
                          ? { channelCount: Math.max(4, cap.effectiveChannels) }
                          : {}),
                    updatedAt: Date.now(),
                  })
                }
              />
            </Stack>
          )}
          {multiProtocol && onOverrideProtocol && (
            <Stack gapPx={4} style={{ layout: { width: pct(100) } }}>
              <Text size={10.5} tone="muted">
                Protocol path (Automatic chooses lowest-latency lossless support)
              </Text>
              <Select
                id={`${idPrefix}-proto-select-${device.id}`}
                aria-label={`Protocol override for ${device.name}`}
                value={device.protocolOverride ?? 'auto'}
                items={[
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
      )}
    </Stack>
  );
}
