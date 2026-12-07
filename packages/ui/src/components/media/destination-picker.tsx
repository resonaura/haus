/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useMemo, useState } from 'react';
import {
  partitionDestinationsByScope,
  type DeviceAudioProfile,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
  type SpeakerRole,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Grid,
  HausButton,
  Pressable,
  Row,
  ScrollView,
  Stack,
  Text,
  TextInput,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { MediaDestinationRow, mediaCategoryIcon } from './destination-row.js';
import { MediaVolumeSlider } from './volume.js';

export { mediaCategoryIcon };

export interface MediaDestinationPickerProps {
  readonly idPrefix?: string;
  readonly sourceLabel?: string;
  readonly firstTimeHausAudioPrompt?: boolean;
  readonly interruptedReason?: string;
  readonly canRestorePreviousOsOutput?: boolean;
  readonly devices: readonly PhysicalMediaDevice[];
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
  readonly savedGroups: readonly SavedMediaGroup[];
  readonly selectedDeviceIds: readonly string[];
  readonly selectedGroupId?: string;
  readonly deviceVolumesPct?: Readonly<Record<string, number>>;
  readonly activeRouteVolumePct?: number;
  readonly activeRouteMuted?: boolean;
  readonly authorizedNearbyIds?: readonly string[];
  readonly onToggleDevice: (deviceId: string) => void;
  readonly onSelectGroup: (groupId: string | undefined) => void;
  readonly onPlayEverywhere?: () => void;
  readonly onOpenGroupComposer?: () => void;
  readonly onDeviceVolume?: (deviceId: string, volumePct: number) => void;
  readonly onMasterVolume?: (volumePct: number) => void;
  readonly onMasterMute?: (muted: boolean) => void;
  readonly onEmergencyStop?: () => void;
  readonly onOverrideProtocol?: (deviceId: string, protocol: MediaProtocolId | undefined) => void;
  readonly onSaveDeviceProfile?: (profile: DeviceAudioProfile) => void;
  readonly onTestChannelTone?: (deviceId: string, role: SpeakerRole) => void;
  readonly onAuthorizeNearby?: (deviceId: string) => void;
  readonly onRestorePreviousOsOutput?: () => void;
  readonly onPairAirPlayFromError?: () => void;
  readonly onClose?: () => void;
}

export function MediaDestinationPicker({
  idPrefix = 'media-picker',
  sourceLabel = 'Haus Audio',
  firstTimeHausAudioPrompt = false,
  interruptedReason,
  canRestorePreviousOsOutput = false,
  devices,
  deviceProfiles,
  savedGroups,
  selectedDeviceIds,
  selectedGroupId,
  deviceVolumesPct = {},
  activeRouteVolumePct,
  activeRouteMuted = false,
  authorizedNearbyIds = [],
  onToggleDevice,
  onSelectGroup,
  onPlayEverywhere,
  onOpenGroupComposer,
  onDeviceVolume,
  onMasterVolume,
  onMasterMute,
  onEmergencyStop,
  onOverrideProtocol,
  onSaveDeviceProfile,
  onTestChannelTone,
  onAuthorizeNearby,
  onRestorePreviousOsOutput,
  onPairAirPlayFromError,
  onClose,
}: MediaDestinationPickerProps) {
  const [query, setQuery] = useState('');
  const [expandedProtocolDeviceId, setExpandedProtocolDeviceId] = useState<string>();
  const selectedSet = useMemo(() => new Set(selectedDeviceIds), [selectedDeviceIds]);
  const nearbyAuthSet = useMemo(() => new Set(authorizedNearbyIds), [authorizedNearbyIds]);

  const visibleDevices = useMemo(
    () => devices.filter((d) => d.available || selectedSet.has(d.id)),
    [devices, selectedSet],
  );
  const hiddenOfflineCount = devices.length - visibleDevices.length;

  const filteredDevices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return visibleDevices;
    return visibleDevices.filter((d) =>
      `${d.name} ${d.roomName ?? ''} ${d.manufacturer ?? ''} ${d.model ?? ''}`
        .toLowerCase()
        .includes(q),
    );
  }, [visibleDevices, query]);

  const partitioned = useMemo(
    () => partitionDestinationsByScope(filteredDevices),
    [filteredDevices],
  );

  const byRoom = useMemo(() => {
    const map = new Map<string, PhysicalMediaDevice[]>();
    for (const dev of partitioned.homeDevices) {
      const room = dev.roomName || 'Home';
      map.set(room, [...(map.get(room) ?? []), dev]);
    }
    return [...map.entries()];
  }, [partitioned.homeDevices]);

  const activeSummary = useMemo(() => {
    if (selectedGroupId) {
      const grp = savedGroups.find((g) => g.id === selectedGroupId);
      if (grp) return `Playing on ${grp.name}`;
    }
    if (selectedDeviceIds.length === 0) return 'Choose speakers or rooms';
    const names = devices.filter((d) => selectedSet.has(d.id)).map((d) => d.name);
    if (names.length === 1) return `Playing on ${names[0]}`;
    return `Playing on ${names.length} speakers`;
  }, [devices, savedGroups, selectedDeviceIds.length, selectedGroupId, selectedSet]);

  const renderDeviceRow = (device: PhysicalMediaDevice, isNearby = false) => (
    <MediaDestinationRow
      key={device.id}
      idPrefix={idPrefix}
      device={device}
      deviceProfile={deviceProfiles?.[device.id]}
      selected={selectedSet.has(device.id)}
      isNearby={isNearby}
      nearbyNeedsConsent={isNearby && !nearbyAuthSet.has(device.id)}
      volumePct={deviceVolumesPct[device.id]}
      protocolExpanded={expandedProtocolDeviceId === device.id}
      onToggle={() => onToggleDevice(device.id)}
      onToggleProtocolExpand={() =>
        setExpandedProtocolDeviceId((cur) => (cur === device.id ? undefined : device.id))
      }
      {...(onDeviceVolume ? { onVolume: (v: number) => onDeviceVolume(device.id, v) } : {})}
      {...(onOverrideProtocol
        ? {
            onOverrideProtocol: (p: MediaProtocolId | undefined) =>
              onOverrideProtocol(device.id, p),
          }
        : {})}
      {...(onSaveDeviceProfile ? { onSaveDeviceProfile } : {})}
      {...(onTestChannelTone ? { onTestSound: () => onTestChannelTone(device.id, 'MONO') } : {})}
      {...(onAuthorizeNearby ? { onAuthorizeNearby: () => onAuthorizeNearby(device.id) } : {})}
    />
  );

  const isCompactSheet = Boolean(onClose);
  const gridColumns = isCompactSheet ? 1 : 2;
  const gridMinWidth = isCompactSheet ? 0 : 280;

  const listBody = (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      {savedGroups.length > 0 && (
        <Stack gapPx={5} style={{ layout: { width: pct(100) } }}>
          <Text size={10.5} weight={600} tone="muted">
            SAVED GROUPS & SURROUND
          </Text>
          <Grid columns={gridColumns} minColumnWidthPx={isCompactSheet ? 0 : 240} gapPx={8}>
            {savedGroups.map((group) => {
              const active = selectedGroupId === group.id;
              return (
                <Pressable
                  key={group.id}
                  id={`${idPrefix}-group-${group.id}`}
                  ariaPressed={active}
                  onActivate={() => onSelectGroup(active ? undefined : group.id)}
                  style={{
                    layout: {
                      display: 'flex',
                      direction: 'row',
                      alignItems: 'center',
                      justifyContent: 'between',
                      width: pct(100),
                      padding: insets(8, 10),
                    },
                    material: new SolidMaterial(
                      active ? rgba(48, 209, 88, 0.14) : colorToken('surfaceSecondary'),
                    ),
                    border: {
                      width: 1,
                      color: active ? rgba(48, 209, 88, 0.4) : colorToken('borderSubtle'),
                    },
                    corners: corners(12),
                  }}
                >
                  <Row align="center" gapPx={8} style={{ pointerEvents: 'none' }}>
                    <UiIcon name="layers" size={15} />
                    <Stack gapPx={1}>
                      <Text size={12.5} weight={600}>
                        {group.name}
                      </Text>
                      <Text size={10.5} tone="muted">
                        {group.mode === 'surround'
                          ? `${group.layout} Surround · ${group.members.length} speakers`
                          : group.mode === 'stereo-pair'
                            ? 'Stereo Pair'
                            : `${group.members.length} rooms`}
                      </Text>
                    </Stack>
                  </Row>
                  {active && <UiIcon name="check-circle" size={15} />}
                </Pressable>
              );
            })}
          </Grid>
        </Stack>
      )}

      {byRoom.map(([roomName, roomDevices]) => (
        <Stack key={roomName} gapPx={5} style={{ layout: { width: pct(100) } }}>
          <Text size={10.5} weight={600} tone="muted">
            {`${roomName.toUpperCase()} (${roomDevices.length})`}
          </Text>
          <Grid columns={gridColumns} minColumnWidthPx={gridMinWidth} gapPx={8}>
            {roomDevices.map((dev) => renderDeviceRow(dev, false))}
          </Grid>
        </Stack>
      ))}

      {partitioned.nearbyDevices.length > 0 && (
        <Stack gapPx={5} style={{ layout: { width: pct(100) } }}>
          <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
            <Text size={10.5} weight={600} tone="muted">
              ON THIS NETWORK (NEARBY)
            </Text>
            <Text size={10} tone="muted">
              Not added to your home
            </Text>
          </Row>
          <Grid columns={gridColumns} minColumnWidthPx={gridMinWidth} gapPx={8}>
            {partitioned.nearbyDevices.map((dev) => renderDeviceRow(dev, true))}
          </Grid>
        </Stack>
      )}

      {filteredDevices.length === 0 && (
        <Stack
          gapPx={3}
          style={{
            layout: { width: pct(100), padding: insets(16) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(12),
          }}
        >
          <Text size={12.5} weight={600}>
            {query.trim()
              ? 'No matching speakers or displays found.'
              : hiddenOfflineCount > 0
                ? 'No online speakers right now'
                : 'No speakers or TVs discovered yet'}
          </Text>
          {hiddenOfflineCount > 0 && !query.trim() && (
            <Text size={11} tone="muted">
              {`${hiddenOfflineCount} offline ${hiddenOfflineCount === 1 ? 'device is' : 'devices are'} hidden until back online.`}
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );

  return (
    <Stack
      id={idPrefix}
      role="region"
      ariaLabel={`${sourceLabel} destinations`}
      gapPx={10}
      style={{ layout: { width: pct(100) } }}
    >
      <Row justify="between" align="center" gapPx={8} wrap style={{ layout: { width: pct(100) } }}>
        <Row align="center" gapPx={8} wrap>
          <Text size={14.5} weight={600}>
            {activeSummary}
          </Text>
          <Text size={11} tone="muted">
            {hiddenOfflineCount > 0
              ? `${visibleDevices.length} online · ${hiddenOfflineCount} offline hidden`
              : `${visibleDevices.length} ${visibleDevices.length === 1 ? 'device' : 'devices'}`}
          </Text>
        </Row>
        <Row gapPx={6} align="center" wrap>
          {visibleDevices.length > 4 && (
            <TextInput
              id={`${idPrefix}-search`}
              inputType="search"
              ariaLabel="Filter speakers and rooms"
              placeholder="Filter speakers…"
              value={query}
              onChange={setQuery}
              style={{ layout: { width: px(200) } }}
            />
          )}
          {onPlayEverywhere && partitioned.homeDevices.length > 1 && (
            <HausButton
              id={`${idPrefix}-everywhere`}
              size="sm"
              variant="plain"
              onPress={onPlayEverywhere}
            >
              Play everywhere
            </HausButton>
          )}
          {onOpenGroupComposer && (
            <HausButton
              id={`${idPrefix}-compose-group`}
              size="sm"
              variant="plain"
              onPress={onOpenGroupComposer}
            >
              Group…
            </HausButton>
          )}
        </Row>
      </Row>

      {firstTimeHausAudioPrompt && (
        <Stack
          role="status"
          gapPx={4}
          style={{
            layout: { padding: insets(10, 12), width: pct(100) },
            material: new SolidMaterial(rgba(10, 132, 255, 0.14)),
            border: { width: 1, color: rgba(10, 132, 255, 0.35) },
            corners: corners(12),
          }}
        >
          <Text size={12} weight={600}>
            Haus Audio is now your system output
          </Text>
          <Text size={11} tone="muted">
            Pick any speaker, TV, or group below. Haus remembers your choice for next time.
          </Text>
        </Stack>
      )}

      {interruptedReason && (
        <Row
          role="alert"
          justify="between"
          align="center"
          gapPx={10}
          style={{
            layout: { padding: insets(10, 12), width: pct(100) },
            material: new SolidMaterial(rgba(255, 69, 58, 0.14)),
            border: { width: 1, color: rgba(255, 69, 58, 0.35) },
            corners: corners(12),
          }}
        >
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={12} weight={600}>
              Playback route interrupted
            </Text>
            <Text size={11} tone="muted">
              {interruptedReason}
            </Text>
          </Stack>
          <Row align="center" gapPx={8}>
            {onPairAirPlayFromError && /airplay|470|pair/i.test(interruptedReason) && (
              <HausButton
                id={`${idPrefix}-pair-airplay-pin`}
                size="sm"
                variant="filled"
                onPress={onPairAirPlayFromError}
              >
                Pair with PIN
              </HausButton>
            )}
            {canRestorePreviousOsOutput && onRestorePreviousOsOutput && (
              <HausButton
                id={`${idPrefix}-restore-os`}
                size="sm"
                variant="plain"
                onPress={onRestorePreviousOsOutput}
              >
                Restore system speaker
              </HausButton>
            )}
          </Row>
        </Row>
      )}

      {selectedDeviceIds.length > 0 && (onMasterVolume || onMasterMute || onEmergencyStop) && (
        <Stack
          gapPx={8}
          style={{
            layout: { width: pct(100), padding: insets(10, 12) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(14),
          }}
        >
          <Row justify="between" align="center" gapPx={8} style={{ layout: { width: pct(100) } }}>
            <Text size={12} weight={600}>
              Master Output Controls
            </Text>
            <Row gapPx={6} align="center">
              {onMasterMute && (
                <HausButton
                  id={`${idPrefix}-master-mute`}
                  size="sm"
                  variant={activeRouteMuted ? 'filled' : 'plain'}
                  onPress={() => onMasterMute(!activeRouteMuted)}
                >
                  {activeRouteMuted ? 'Unmute' : 'Mute'}
                </HausButton>
              )}
              {onEmergencyStop && (
                <HausButton
                  id={`${idPrefix}-emergency-stop`}
                  size="sm"
                  variant="plain"
                  onPress={onEmergencyStop}
                >
                  Stop Audio
                </HausButton>
              )}
            </Row>
          </Row>
          {onMasterVolume && (
            <MediaVolumeSlider
              id={`${idPrefix}-master-volume`}
              label="Master volume"
              volumePct={activeRouteVolumePct}
              muted={activeRouteMuted}
              size="md"
              onVolume={onMasterVolume}
            />
          )}
        </Stack>
      )}

      {isCompactSheet ? (
        <ScrollView
          id={`${idPrefix}-scroll`}
          orientation="vertical"
          hideScrollBar
          style={{ layout: { maxHeight: px(380), width: pct(100), direction: 'column' } }}
        >
          {listBody}
        </ScrollView>
      ) : (
        listBody
      )}

      {onClose && (
        <Row justify="end" style={{ layout: { width: pct(100) } }}>
          <HausButton id={`${idPrefix}-done`} size="sm" variant="filled" onPress={onClose}>
            Done
          </HausButton>
        </Row>
      )}
    </Stack>
  );
}
