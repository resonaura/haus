/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useRef, useState } from 'react';
import type { KeyEvent } from '@gpuix/react';
import { LightOutputMemory } from '@haus/core/optimistic';
import { defaults } from '@haus/core/preferences';
import { RegistryController } from '@haus/ha/ui/registry';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { applyDemoAction } from '@haus/ha/view/demo/action';
import { updateFavorite } from '@haus/ha/view/home/actions';
import type { HomeSessionStatusInfo } from '@haus/ui/components';
import type { SidebarBackdrop } from '../platform/sidebar.js';
import type { GpuiPlatform } from './platform.js';
import { availableDeviceActions } from '@haus/client/home';
import { HomeWorkspace } from './home/workspace.js';

export const demoLamp = 'light.corner_lamp';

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
  const [snapshot, setSnapshot] = useState(createDemoSnapshot);
  const [preferences, setPreferences] = useState(defaults);
  const [lightMemory] = useState(() => new LightOutputMemory());
  const projectedSnapshot = useMemo(() => {
    for (const entity of snapshot.states) lightMemory.remember(entity);
    const states = snapshot.states.map((entity) => lightMemory.complete(entity));
    return states.some((entity, idx) => entity !== snapshot.states[idx])
      ? { ...snapshot, states }
      : snapshot;
  }, [lightMemory, snapshot]);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const [registry] = useState(
    () =>
      new RegistryController({
        snapshot: () => latest.current,
        context: () => ({ mode: 'demo', generation: 0, status: 'connected' }),
        commit: setSnapshot,
        request: async () => {
          throw new Error('The demo home has no remote registry.');
        },
      }),
  );
  return (
    <HomeWorkspace
      snapshot={projectedSnapshot}
      registry={registry}
      preferences={preferences}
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
      onControl={(target, intent, value) => {
        const actions = availableDeviceActions(snapshot, target, intent, value);
        if (!actions.length) return;
        setSnapshot((value) => actions.reduce(applyDemoAction, value));
        setPreferences((value) => {
          const manualUsage = { ...value.manualUsage };
          const lastUsed = Date.now();
          for (const action of actions) {
            const id = action.target.entity_id;
            manualUsage[id] = { count: (manualUsage[id]?.count ?? 0) + 1, lastUsed };
          }
          return { ...value, manualUsage };
        });
      }}
      onFavorite={(id, favorite) =>
        setPreferences((value) => updateFavorite(snapshot, value, id, favorite) ?? value)
      }
      onTheme={(theme) => setPreferences((value) => ({ ...value, theme }))}
      onGrouping={(autoGroupLights) => setPreferences((value) => ({ ...value, autoGroupLights }))}
      onPreferencesPatch={(patch) => setPreferences((value) => ({ ...value, ...patch }))}
      onResetLightGroups={() => setPreferences((value) => ({ ...value, disabledLightGroups: [] }))}
    />
  );
}
