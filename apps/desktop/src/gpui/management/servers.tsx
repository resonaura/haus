/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ConnectedServersView } from '@haus/client/management';
import type { Preferences } from '@haus/core/preferences';
import type { Snapshot } from '@haus/ha/types';
import type { HomeRoute, SidebarContextualNav } from '@haus/ui/components';
import type { HostSystemPorts } from '@haus/host/runtime/servers-port';
import { GpuiLiveTerminal } from './live-terminal.js';
import { GpuiServiceConsoleModal } from './service-console.js';

export function GpuiServersView({
  snapshot,
  preferences,
  columns = 3,
  demo,
  system,
  onCopyText,
  onSaved,
  onPreferencesPatch,
  onGo,
  onContextualSidebarChange,
}: {
  readonly snapshot: Snapshot;
  readonly preferences?: Preferences;
  readonly columns?: number;
  readonly demo?: boolean;
  readonly system?: HostSystemPorts;
  readonly onCopyText?: (text: string) => void;
  readonly onSaved?: () => void;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onGo?: (route: HomeRoute) => void;
  readonly onContextualSidebarChange?: (context: SidebarContextualNav | undefined) => void;
}) {
  return (
    <ConnectedServersView
      snapshot={snapshot}
      preferences={preferences}
      columns={columns}
      demo={demo}
      serversPort={system?.servers}
      onSaved={onSaved}
      onPreferencesPatch={onPreferencesPatch}
      onGo={onGo}
      onContextualSidebarChange={onContextualSidebarChange}
      renderLogs={(server, demoLogs) => (
        <GpuiLiveTerminal
          serverId={server.managedId ?? server.id}
          serverName={server.name}
          target={{ kind: 'hub-logs' }}
          demo={demo}
          demoLogs={demoLogs}
          terminal={system?.terminal}
          onCopyText={onCopyText}
        />
      )}
      renderTerminal={(server) => (
        <GpuiLiveTerminal
          serverId={server.managedId ?? server.id}
          serverName={server.name}
          target={{ kind: 'shell' }}
          demo={demo}
          terminal={system?.terminal}
          onCopyText={onCopyText}
        />
      )}
      renderServiceConsole={({ serverId, serverName, consoleState, onChangeMode, onClose }) => (
        <GpuiServiceConsoleModal
          serverId={serverId}
          serverName={serverName}
          consoleState={consoleState}
          demo={demo}
          terminal={system?.terminal}
          onCopyText={onCopyText}
          onChangeMode={onChangeMode}
          onClose={onClose}
        />
      )}
    />
  );
}
