/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { RemotesWorkspace } from '@haus/ui/components';
import { useRemoteDispatch, useRemotesPort, type RemotesRuntime } from '../../../../shared/remotes';
import type { Route } from '../../app/navigation';
import type { useHaus } from '../../hooks/useHaus';

type Haus = ReturnType<typeof useHaus>;

/**
 * Hosts the shared remotes screen for Electron. It stays mounted while any route is open so
 * physical-remote presses keep running bound scenes; the page itself shows on the Remotes route.
 */
export function RemotesHost({ route, haus }: { route: Route; haus: Haus }) {
  const runtime: RemotesRuntime = {
    snapshot: haus.snapshot,
    preferences: haus.preferences,
    canEdit: haus.mode === 'demo' || haus.status === 'connected',
    scope: haus.session?.url,
    call: (action) => haus.act(action),
    saveRemotes: (remotes) => haus.savePreferences({ remotes }),
    onError: (error) =>
      haus.notify(error instanceof Error ? error.message : 'A remote action failed.'),
  };
  const port = useRemotesPort(runtime);
  useRemoteDispatch(runtime);
  return route.kind === 'remotes' ? <RemotesWorkspace port={port} /> : null;
}
