/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, type ReactNode, type RefObject } from 'react';
import type { ManagementPort } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import type { Preferences } from '@haus/ha/view/preferences';
import { isActiveLight } from '@haus/ha/view/room-devices';
import { useOnNow } from '@haus/ui/controls';
import { RoomSection, UiIcon } from '@haus/ui/components';
import { Box, Stack, Text } from '@haus/ui/primitives';
import type { DeviceControl } from '../home/cards.js';
import type { homeDashboard, HomeDevice } from '../home/model.js';
import { roomIcon } from '../home/navigation.js';
import type { HomeRoute } from '../shell.js';
import { GpuiMediaCategoryBanner } from './view.js';

type HomeDashboard = ReturnType<typeof homeDashboard>;

function deviceCountCaption(count: number): string {
  return `${count} ${count === 1 ? 'device' : 'devices'}`;
}

export function CategoryDevicesContent({
  category,
  home,
  snapshot,
  preferences,
  management,
  roomIcons,
  userLightOffRef,
  renderDevices,
  onControl,
  onPreferencesPatch,
  onGo,
}: {
  readonly category: HomeDashboard['categories'][number];
  readonly home: HomeDashboard;
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly management?: ManagementPort;
  readonly roomIcons: Readonly<Record<string, string>>;
  readonly userLightOffRef?: RefObject<Map<string, number>>;
  readonly renderDevices: (devices: readonly HomeDevice[]) => ReactNode;
  readonly onControl: DeviceControl;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onGo: (route: HomeRoute) => void;
}) {
  const onNowEnabled = category.id === 'lights';
  const getId = useCallback((item: HomeDevice) => item.id, []);
  const isActive = useCallback((item: HomeDevice) => isActiveLight(item.accessory), []);
  const isAvailable = useCallback((item: HomeDevice) => item.available, []);
  const onNow = useOnNow({
    items: category.devices,
    enabled: onNowEnabled,
    getId,
    isActive,
    isAvailable,
    userDismissedRef: userLightOffRef,
  });

  const active = onNowEnabled ? onNow.items : [];
  const retained = onNowEnabled ? onNow.retained : new Set<string>();
  const remaining = category.devices.filter((item) => !retained.has(item.id));

  const mediaHeader =
    category.id === 'media' ? (
      <GpuiMediaCategoryBanner
        snapshot={snapshot}
        preferences={preferences}
        management={management}
        onControl={onControl}
        onPreferencesPatch={onPreferencesPatch}
        onGo={onGo}
      />
    ) : null;

  if (!category.devices.length) {
    return (
      <Stack gapPx={12}>
        {mediaHeader}
        <Text tone="muted">No devices in this category.</Text>
      </Stack>
    );
  }

  const byArea = new Map<string, HomeDevice[]>();
  for (const item of remaining) {
    const key = item.accessory.areaId || 'unassigned';
    byArea.set(key, [...(byArea.get(key) ?? []), item]);
  }
  const orderedAreaIds = [
    ...home.navigationRooms.map((room) => room.id).filter((id) => byArea.has(id)),
    ...[...byArea.keys()].filter(
      (id) => !home.navigationRooms.some((room) => item_eq(room.id, id)),
    ),
  ];

  return (
    <Stack gapPx={0}>
      {mediaHeader}
      {onNowEnabled && active.length > 0 && (
        <Box
          motion={{
            initial: { opacity: 0 },
            animate: { opacity: 1 },
            durationMs: 220,
            ease: 'easeOut',
          }}
        >
          <RoomSection
            name="On Now"
            icon={<UiIcon name="lightbulb" size={18} />}
            caption={deviceCountCaption(active.length)}
          >
            {renderDevices(active)}
          </RoomSection>
        </Box>
      )}
      {orderedAreaIds.map((areaId) => {
        const roomDevices = byArea.get(areaId) ?? [];
        const roomInfo = home.navigationRooms.find((item) => item.id === areaId);
        return (
          <RoomSection
            key={areaId}
            name={roomInfo?.name ?? 'Unassigned'}
            icon={
              roomInfo ? (
                <UiIcon name={roomIcon(roomInfo.name, roomIcons[roomInfo.id])} size={18} />
              ) : (
                <UiIcon name="layout-grid" size={18} />
              )
            }
            caption={deviceCountCaption(roomDevices.length)}
            onOpen={roomInfo ? () => onGo(`room:${roomInfo.id}`) : undefined}
          >
            {renderDevices(roomDevices)}
          </RoomSection>
        );
      })}
    </Stack>
  );
}

function item_eq(a: string, b: string): boolean {
  return a === b;
}
