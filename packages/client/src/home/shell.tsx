/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import {
  SidebarLayout,
  sidebarWidths,
  type HomeRoute,
  type SidebarContextualNav,
  type SidebarGroup,
  type SidebarItem,
} from '@haus/ui/components';
import type { DesktopWindowControlsMode } from '@haus/ui/tokens';

export interface SidebarBackdropPort {
  subscribe(listener: () => void): () => void;
  getSnapshot(): boolean;
  update(width: number, dark: boolean): void;
  dispose(): void;
}

const items: readonly SidebarItem<HomeRoute>[] = [
  { id: 'home', label: 'Home', icon: 'house' },
  { id: 'cameras', label: 'Cameras', icon: 'clapperboard' },
];
const subscribeFallback = () => () => {};
const opaque = () => false;

export function ClientShell({
  sidebar,
  route,
  onSelect,
  dark = true,
  groups,
  footer,
  contextual,
  expandedWidth = sidebarWidths.expanded,
  fullscreen = false,
  windowControls,
  trafficLights = false,
  animateEntrance = false,
  children,
}: {
  sidebar?: SidebarBackdropPort;
  route: HomeRoute;
  onSelect: (route: HomeRoute) => void;
  dark?: boolean;
  groups?: readonly SidebarGroup<HomeRoute>[];
  footer?: SidebarItem<HomeRoute>;
  contextual?: SidebarContextualNav;
  expandedWidth?: number;
  fullscreen?: boolean;
  windowControls?: DesktopWindowControlsMode;
  trafficLights?: boolean;
  animateEntrance?: boolean;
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
      windowControls={windowControls}
      trafficLights={trafficLights}
      animateEntrance={animateEntrance}
    >
      {children}
    </SidebarLayout>
  );
}
