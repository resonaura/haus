/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo } from 'react';
import { DEFAULT_HAPTICS, type HapticPort, type HapticState } from '@haus/ui/controls';

export function useElectronHaptics(): HapticPort | undefined {
  return useMemo(() => {
    const api = window.hausNative;
    if (!api?.getHaptics) return undefined;
    let state: HapticState = {
      preferences: DEFAULT_HAPTICS,
      capability: 'unsupported',
      description: 'Checking trackpad feedback…',
    };
    const listeners = new Set<() => void>();
    const publish = (next: HapticState) => {
      state = next;
      for (const listener of listeners) listener();
    };
    void api.getHaptics().then(publish, () =>
      publish({
        ...state,
        capability: 'failed',
        description: 'Trackpad feedback settings could not be loaded.',
      }),
    );
    return {
      perform: (kind) => {
        if (document.visibilityState === 'visible') api.controlFeedback(kind);
      },
      getSnapshot: () => state,
      subscribe: (listener) => {
        listeners.add(listener);
        void api.getHaptics(true).then(publish, () =>
          publish({
            ...state,
            capability: 'failed',
            description: 'Trackpad support could not be checked.',
          }),
        );
        return () => listeners.delete(listener);
      },
      update: async (preferences) => publish(await api.setHaptics(preferences)),
    };
  }, []);
}
