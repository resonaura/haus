/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { KeyEvent } from '@gpuix/react';
import { DEMO_LAMP_ENTITY_ID, useDemoHomeState } from '@haus/client/home';
import type { HomeSessionStatusInfo } from '@haus/ui/components';
import type { SidebarBackdrop } from '../platform/sidebar.js';
import { HomeWorkspace } from './home/workspace.js';
import type { GpuiPlatform } from './platform.js';

export const demoLamp = DEMO_LAMP_ENTITY_ID;

export function Preview({
  platform,
  sidebar,
  subscribeKeyDown,
  onConnect,
  onDisconnect,
  onToggleDemo,
  sessionMeta,
  systemTheme,
  reducedTransparency,
  animateEntrance,
}: {
  platform: GpuiPlatform;
  sidebar?: SidebarBackdrop;
  subscribeKeyDown?: (listener: (event: KeyEvent) => void) => () => void;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onToggleDemo?: (enabled: boolean) => void;
  sessionMeta?: HomeSessionStatusInfo;
  systemTheme?: 'light' | 'dark';
  reducedTransparency?: boolean;
  animateEntrance?: boolean;
}) {
  const demo = useDemoHomeState();
  return (
    <HomeWorkspace
      {...demo}
      platform={platform}
      sidebar={sidebar}
      subscribeKeyDown={subscribeKeyDown}
      demo
      canFavorite
      sessionMeta={sessionMeta}
      onConnect={onConnect}
      onDisconnect={onDisconnect}
      onToggleDemo={onToggleDemo}
      systemTheme={systemTheme}
      reducedTransparency={reducedTransparency}
      animateEntrance={animateEntrance}
    />
  );
}
