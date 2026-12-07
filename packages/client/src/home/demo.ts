/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useMemo, useRef, useState } from 'react';
import { LightOutputMemory } from '@haus/core/optimistic';
import { defaults, type Preferences } from '@haus/core/preferences';
import { RegistryController } from '@haus/ha/ui/registry';
import { applyDemoAction } from '@haus/ha/view/demo/action';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import {
  availableDeviceActions,
  updateFavorite,
  type DeviceControl,
} from '@haus/ha/view/home/actions';

export const DEMO_LAMP_ENTITY_ID = 'light.corner_lamp';

/** Shared interactive demo home state with optimistic light memory and local registry editing. */
export function useDemoHomeState() {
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

  const onControl = useCallback<DeviceControl>((target, intent, value) => {
    const actions = availableDeviceActions(latest.current, target, intent, value);
    if (!actions.length) return;
    setSnapshot((prev) => actions.reduce(applyDemoAction, prev));
    setPreferences((prev) => {
      const manualUsage = { ...prev.manualUsage };
      const lastUsed = Date.now();
      for (const action of actions) {
        const id = action.target.entity_id;
        manualUsage[id] = { count: (manualUsage[id]?.count ?? 0) + 1, lastUsed };
      }
      return { ...prev, manualUsage };
    });
  }, []);

  const onFavorite = useCallback(
    (id: string, favorite: boolean) =>
      setPreferences((prev) => updateFavorite(latest.current, prev, id, favorite) ?? prev),
    [],
  );

  const onTheme = useCallback(
    (theme: Preferences['theme']) => setPreferences((prev) => ({ ...prev, theme })),
    [],
  );

  const onGrouping = useCallback(
    (autoGroupLights: boolean) => setPreferences((prev) => ({ ...prev, autoGroupLights })),
    [],
  );

  const onPreferencesPatch = useCallback(
    (patch: Partial<Preferences>) => setPreferences((prev) => ({ ...prev, ...patch })),
    [],
  );

  const onResetLightGroups = useCallback(
    () => setPreferences((prev) => ({ ...prev, disabledLightGroups: [] })),
    [],
  );

  return {
    snapshot: projectedSnapshot,
    registry,
    preferences,
    onControl,
    onFavorite,
    onTheme,
    onGrouping,
    onPreferencesPatch,
    onResetLightGroups,
  };
}
