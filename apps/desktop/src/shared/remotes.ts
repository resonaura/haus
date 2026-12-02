/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useRef } from 'react';
import type { Preferences } from '@haus/core/preferences';
import type { RemoteLayout, RemotesPort } from '@haus/core/remote';
import { buildRemotesPort, findIrDevices, RemoteDispatcher } from '@haus/ha/remote';
import type { HausAction, Snapshot } from '@haus/ha/types';

/** What a desktop client must supply; both Electron and GPUIX wire it to their own session. */
export interface RemotesRuntime {
  readonly snapshot: Pick<Snapshot, 'devices' | 'entities' | 'states'>;
  readonly preferences: Pick<Preferences, 'remotes'>;
  readonly canEdit: boolean;
  /** Identifies the Hub/home so a session change drops the physical-press baseline. */
  readonly scope?: string;
  readonly call: (action: HausAction) => Promise<unknown>;
  readonly saveRemotes: (remotes: Record<string, RemoteLayout>) => void;
  readonly onError: (error: unknown) => void;
}

/** True when at least one Haus-compatible IR receiver is known; unlocks the Remotes screen. */
export function hasIrDevice(snapshot: Pick<Snapshot, 'devices' | 'entities' | 'states'>): boolean {
  return findIrDevices(snapshot).length > 0;
}

export function useRemotesPort(runtime: RemotesRuntime): RemotesPort {
  const latest = useRef(runtime);
  latest.current = runtime;
  const { snapshot, preferences, canEdit } = runtime;
  return useMemo(
    () =>
      buildRemotesPort({
        snapshot,
        remotes: preferences.remotes,
        canEdit,
        call: (action) => latest.current.call(action),
        saveRemotes: (remotes) => latest.current.saveRemotes(remotes),
      }),
    [snapshot, preferences.remotes, canEdit],
  );
}

/** Runs bound scenes/automations for physical-remote presses on remotes with `listen` enabled. */
export function useRemoteDispatch(runtime: RemotesRuntime): void {
  const dispatcher = useRef(new RemoteDispatcher());
  const latest = useRef(runtime);
  latest.current = runtime;
  const { snapshot, preferences, scope } = runtime;

  useEffect(() => dispatcher.current.reset(), [scope]);
  useEffect(() => {
    for (const action of dispatcher.current.observe(snapshot, preferences.remotes)) {
      latest.current.call(action).catch((error: unknown) => latest.current.onError(error));
    }
  }, [snapshot, preferences.remotes, scope]);
}
