/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  resolveRoomIconName,
  type ServerDetailTabId,
  type ServerSummaryRecord,
} from '@haus/core/transport';
import type { DeviceCategory } from '../../../categories/index.js';
import { DEVICE_ICONS, UI_ICONS, type UiIconName } from '../../icons.js';
import { resolveServerGlyphName } from '../../servers/server-card.js';
import type {
  SidebarContextualItem,
  SidebarContextualNav,
  SidebarGroup,
  SidebarItem,
} from '../../sidebar.js';

export type HomeRoute =
  | 'home'
  | 'audio'
  | 'cameras'
  | 'scenes'
  | 'remotes'
  | 'favorites'
  | 'automations'
  | 'rooms'
  | 'devices'
  | 'integrations'
  | 'addons'
  | 'servers'
  | 'hidden'
  | 'settings'
  | 'attention'
  | 'statistics'
  | 'menu'
  | `room:${string}`
  | `category:${string}`;

export interface WorkspaceNavigationSummary {
  readonly categories: readonly { readonly id: DeviceCategory; readonly name: string }[];
  readonly navigationRooms: readonly { readonly id: string; readonly name: string }[];
  readonly registeredDeviceCount: number;
  readonly hiddenCount: number;
}

function isUiIconName(value: string): value is UiIconName {
  return Object.hasOwn(UI_ICONS, value);
}

export function roomIcon(name: string, customIconId?: string): UiIconName {
  const resolved = resolveRoomIconName(name, customIconId);
  return isUiIconName(resolved) ? resolved : 'house';
}

export const WORKSPACE_ROUTE_LABELS: Readonly<Record<string, string>> = {
  home: 'Welcome home.',
  audio: 'Audio & Intercom',
  cameras: 'Cameras',
  scenes: 'Scenes',
  remotes: 'Remotes',
  favorites: 'Favorites',
  automations: 'Automations',
  settings: 'Settings',
  attention: 'Attention',
  rooms: 'Rooms',
  devices: 'Devices',
  integrations: 'Integrations',
  addons: 'Apps',
  servers: 'Servers',
  hidden: 'Hidden',
  statistics: 'Statistics',
  menu: 'More',
};

export const settingsLink: SidebarItem<HomeRoute> = {
  id: 'settings',
  label: 'Settings',
  icon: 'settings-2',
};

export function buildWorkspaceNavigation(
  home: WorkspaceNavigationSummary,
  roomIcons?: Readonly<Record<string, string>>,
  hasRemotes = false,
): SidebarGroup<HomeRoute>[] {
  return [
    {
      items: [
        { id: 'home', label: 'Home', icon: 'house' },
        { id: 'audio', label: 'Audio & Intercom', icon: 'speaker' },
        { id: 'scenes', label: 'Scenes', icon: 'sparkles' },
        { id: 'favorites', label: 'Favorites', icon: 'heart' },
        { id: 'automations', label: 'Automations', icon: 'zap' },
        ...(hasRemotes
          ? [{ id: 'remotes' as const, label: 'Remotes', icon: 'radio' as const }]
          : []),
      ],
    },
    {
      title: 'YOUR HOME',
      items: [
        ...home.categories.map((category) => ({
          id: `category:${category.id}` as const,
          label: category.name,
          icon: DEVICE_ICONS[category.id],
        })),
        { id: 'servers', label: 'Servers', icon: 'server' },
      ],
    },
    {
      title: 'ROOMS',
      count: home.navigationRooms.length,
      items: home.navigationRooms.map((room) => ({
        id: `room:${room.id}`,
        label: room.name,
        icon: roomIcon(room.name, roomIcons?.[room.id]),
      })),
    },
    {
      title: 'MANAGE HOME',
      items: [
        { id: 'rooms', label: 'Rooms', icon: 'house' },
        { id: 'devices', label: 'Devices', icon: 'layout-grid', badge: home.registeredDeviceCount },
        { id: 'integrations', label: 'Integrations', icon: 'cable' },
        { id: 'addons', label: 'Apps', icon: 'box' },
        { id: 'statistics', label: 'Statistics', icon: 'activity' },
        { id: 'hidden', label: 'Hidden', icon: 'archive', badge: home.hiddenCount },
      ],
    },
  ];
}

/** The places a narrow window keeps one tap away; the last one leads to all the others. */
export const COMPACT_NAVIGATION: readonly SidebarItem<HomeRoute>[] = [
  { id: 'home', label: 'Home', icon: 'house' },
  { id: 'rooms', label: 'Rooms', icon: 'door-open' },
  { id: 'scenes', label: 'Scenes', icon: 'sparkles' },
  { id: 'automations', label: 'Automations', icon: 'zap' },
  { id: 'menu', label: 'More', icon: 'layout-grid' },
];

/** The same without the places that this home does not have. */
export function compactNavigation(
  groups: readonly SidebarGroup<HomeRoute>[],
): readonly SidebarItem<HomeRoute>[] {
  const places = new Set(groups.flatMap((group) => group.items.map((item) => item.id)));
  return COMPACT_NAVIGATION.filter(({ id }) => id === 'menu' || places.has(id));
}

/** The tab a page belongs to, so the bar says where the person is on every page. */
export function compactTab(route: HomeRoute): HomeRoute {
  if (route === 'rooms' || route.startsWith('room:')) return 'rooms';
  if (route === 'home' || route.startsWith('category:')) return 'home';
  return route === 'scenes' || route === 'automations' ? route : 'menu';
}

export function buildServerSidebarNav({
  name,
  kind,
  managed,
  hasNvr,
  canManage = true,
  status,
  activeTab,
  onSelectTab,
  onBack,
}: {
  readonly name: string;
  readonly kind: ServerSummaryRecord['kind'];
  readonly managed: boolean;
  readonly hasNvr: boolean;
  readonly canManage?: boolean;
  readonly status?: 'online' | 'offline' | 'paused' | 'unknown';
  readonly activeTab: ServerDetailTabId;
  readonly onSelectTab: (tab: ServerDetailTabId) => void;
  readonly onBack: () => void;
}): SidebarContextualNav {
  const isHubServer = kind === 'hub' || kind === 'nvr' || managed;
  const items: readonly SidebarContextualItem[] = [
    { id: 'overview', testId: 'server-tab-overview', label: 'Overview', icon: 'gauge' },
    { id: 'storage', testId: 'server-tab-storage', label: 'Disks', icon: 'hard-drive' },
    { id: 'services', testId: 'server-tab-services', label: 'Services', icon: 'boxes' },
    { id: 'terminal', testId: 'server-tab-terminal', label: 'Terminal', icon: 'terminal-square' },
    ...(isHubServer
      ? ([{ id: 'logs', testId: 'server-tab-logs', label: 'Logs', icon: 'scroll-text' }] as const)
      : []),
    ...(hasNvr
      ? ([{ id: 'nvr', testId: 'server-tab-nvr', label: 'NVR', icon: 'video' }] as const)
      : []),
    ...(canManage
      ? ([
          { id: 'settings', testId: 'server-tab-settings', label: 'Settings', icon: 'settings-2' },
        ] as const)
      : []),
  ];
  return {
    backId: 'server-detail-back',
    backLabel: 'Servers',
    eyebrow: 'HOME SERVER',
    title: name,
    iconName: resolveServerGlyphName({ kind, nvr: hasNvr ? { hasNvr: true } : undefined }),
    status,
    activeId: activeTab,
    items,
    onSelect: (id) => onSelectTab(id as ServerDetailTabId),
    onBack,
  };
}
