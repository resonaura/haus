/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import {
  SidebarLayout,
  sidebarWidths,
  type SidebarContextualNav,
  type SidebarGroup,
  type SidebarItem,
} from '@haus/ui/components';
import type { SidebarBackdrop } from '../platform/sidebar.js';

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
  | `room:${string}`
  | `category:${string}`;
const items: readonly SidebarItem<HomeRoute>[] = [
  { id: 'home', label: 'Home', icon: 'house' },
  { id: 'cameras', label: 'Cameras', icon: 'clapperboard' },
];
const subscribeFallback = () => () => {};
const opaque = () => false;

export function DesktopShell({
  sidebar,
  route,
  onSelect,
  dark = true,
  groups,
  footer,
  contextual,
  expandedWidth = sidebarWidths.expanded,
  fullscreen = false,
  trafficLights = process.platform === 'darwin',
  children,
}: {
  sidebar?: SidebarBackdrop;
  route: HomeRoute;
  onSelect: (route: HomeRoute) => void;
  dark?: boolean;
  groups?: readonly SidebarGroup<HomeRoute>[];
  footer?: SidebarItem<HomeRoute>;
  contextual?: SidebarContextualNav;
  expandedWidth?: number;
  fullscreen?: boolean;
  trafficLights?: boolean;
  children: ReactNode;
}) {
  const backedByWindow = useSyncExternalStore(
    sidebar?.subscribe ?? subscribeFallback,
    sidebar?.getSnapshot ?? opaque,
  );

  useLayoutEffect(() => () => sidebar?.dispose(), [sidebar]);
  useLayoutEffect(() => {
    sidebar?.update(expandedWidth, dark);
  }, [sidebar, dark, expandedWidth]);

  return (
    <SidebarLayout
      items={items}
      groups={groups}
      footer={footer}
      contextual={contextual}
      expandedWidth={expandedWidth}
      selected={route}
      onSelect={onSelect}
      backedByWindow={backedByWindow}
      fullscreen={fullscreen}
      trafficLights={trafficLights}
    >
      {children}
    </SidebarLayout>
  );
}
