/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Area } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import { sanitizeLiquidGlassSettings, type LiquidGlassSettings } from '@kgx/ir';
import {
  HomeCategoryBadges,
  HomeCategoryDock,
  HomeSwitcher,
  UiIcon,
  type DeviceHomesPort,
  type HomeRoute,
} from '@haus/ui/components';
import { insets } from '@kgx/ir';
import { KgxButton, Heading, Row, Stack, Text } from '@kgx/ui';
import type { AddDeviceRequest } from '../management/add-device.js';
import type { HomeDashboard } from './model.js';
import { RoomEditAction } from './rooms.js';

export function WorkspacePageHeader({
  category,
  room,
  roomArea,
  route,
  search,
  compact,
  heading,
  demo,
  isAdmin,
  disabled,
  registry,
  homes,
  onGo,
  onAddDevice,
  onConnect,
  onRefresh,
}: {
  readonly category?: HomeDashboard['categories'][number];
  readonly room?: HomeDashboard['navigationRooms'][number];
  readonly roomArea?: Area;
  readonly route: HomeRoute;
  readonly search: boolean;
  /** Puts the actions under the title, where a narrow window has room for them. */
  readonly compact: boolean;
  readonly heading: string;
  readonly demo?: boolean;
  readonly isAdmin: boolean;
  readonly disabled: boolean;
  readonly registry?: Pick<RegistryController, 'saveRoom'>;
  /** The homes of this device, which make a first connection a thing of the past. */
  readonly homes?: DeviceHomesPort;
  readonly onGo: (route: HomeRoute) => void;
  readonly onAddDevice?: (request?: AddDeviceRequest) => void;
  readonly onConnect?: () => void;
  readonly onRefresh?: () => void;
}) {
  const eyebrow =
    route === 'servers'
      ? 'HOME SERVERS'
      : category || route === 'home'
        ? 'HAUS OVERVIEW'
        : room
          ? 'ROOM OVERVIEW'
          : 'THOUGHTFULLY CONNECTED';

  const subtitle =
    !search && route === 'home'
      ? 'Your home. A little closer.'
      : !search && route === 'servers'
        ? 'The machines that keep your home running.'
        : undefined;

  return (
    <Row
      justify="between"
      align={compact ? 'start' : undefined}
      gapPx={compact ? 14 : 10}
      style={{
        layout: { direction: compact ? 'column' : 'row', margin: insets(0, 0, 22, 0) },
      }}
    >
      <Stack gapPx={0}>
        <Text
          tone="muted"
          size={8}
          weight={600}
          style={{
            typography: { letterSpacing: 0.25, lineHeight: 1.5 },
            layout: { margin: insets(0, 0, 7, 0) },
          }}
        >
          {eyebrow}
        </Text>
        <Heading
          id="desktop-page-title"
          level={1}
          size={28}
          weight={600}
          style={{ typography: { lineHeight: 1.08 } }}
        >
          {search ? 'Search' : heading}
        </Heading>
        {subtitle && (
          <Text tone="muted" size={12} style={{ typography: { lineHeight: 1.5 } }}>
            {subtitle}
          </Text>
        )}
      </Stack>
      <Row gapPx={8} align="center" wrap>
        {roomArea && (
          <RoomEditAction
            key={room?.id ?? 'new'}
            room={roomArea}
            registry={isAdmin ? registry : undefined}
            disabled={disabled}
            onSaved={(area) => onGo(`room:${area.area_id}`)}
          />
        )}
        {route === 'home' && (demo || isAdmin) && onAddDevice && (
          <KgxButton
            id="home-add-device"
            variant="plain"
            disabled={disabled}
            onPress={() => onAddDevice({ mode: 'picker' })}
          >
            <Row gapPx={6}>
              <UiIcon name="plus" size={15} />
              <Text size={12.5}>Add device</Text>
            </Row>
          </KgxButton>
        )}
        {route === 'home' && homes && <HomeSwitcher homes={homes.homes} onOpen={homes.onOpen} />}
        {onConnect && !homes && (
          <KgxButton id="connect-home" variant="plain" onPress={onConnect}>
            <Row gapPx={8}>
              <UiIcon name="plus" size={17} />
              <Text size={13}>Connect your home</Text>
            </Row>
          </KgxButton>
        )}
        {onRefresh && (
          <KgxButton id="hub-reconnect" variant="plain" disabled={disabled} onPress={onRefresh}>
            Refresh home
          </KgxButton>
        )}
      </Row>
    </Row>
  );
}

export function WorkspaceCategoryRail({
  categories,
  route,
  activeCategory,
  compact,
  bleedX,
  stickyTopPx,
  liquidGlass,
  onGo,
}: {
  readonly categories: HomeDashboard['categories'];
  readonly route: HomeRoute;
  readonly activeCategory?: HomeDashboard['categories'][number];
  /** A phone has badges that leave with the page, as it has a bar at the bottom already. */
  readonly compact: boolean;
  readonly bleedX: number;
  readonly stickyTopPx?: number;
  readonly liquidGlass?: Partial<LiquidGlassSettings>;
  readonly onGo: (route: HomeRoute) => void;
}) {
  const items = [
    ...categories.filter((item) => item.id !== 'other'),
    { id: 'servers', name: 'Servers', summary: 'Storage & services' },
    ...categories.filter((item) => item.id === 'other'),
  ];
  const selected = route === 'servers' ? 'servers' : (activeCategory?.id ?? null);
  const glass = sanitizeLiquidGlassSettings(liquidGlass);
  const select = (id: string | null) =>
    onGo(id === 'servers' ? 'servers' : id ? `category:${id}` : 'home');

  if (compact)
    return (
      <HomeCategoryBadges
        categories={items}
        selected={selected}
        bleedX={bleedX}
        onSelect={select}
      />
    );
  return (
    <HomeCategoryDock
      categories={items}
      selected={selected}
      bleedX={bleedX}
      stickyTopPx={stickyTopPx}
      liquidGlass={glass}
      onSelect={select}
    />
  );
}
