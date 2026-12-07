/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState, type ReactNode } from 'react';
import type { Preferences } from '@haus/core/preferences';
import {
  buildServiceConsoleRequest,
  mergeRoomIcons,
  resolveServerConnectionState,
  type ActiveServiceConsole,
  type ClientTerminalPort,
  type ServerIdentityPatch,
  type ServerRoomOption,
  type ServerSummaryRecord,
} from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import {
  ServersManagementWorkspace,
  buildServerSidebarNav,
  type HomeRoute,
  type PortableServersManagementPort,
  type SidebarContextualNav,
} from '@haus/ui/components';
import { ClientLiveTerminal, type ClientTerminalSurfaceProps } from './live-terminal.js';
import { ClientServiceConsoleModal } from './service-console.js';

export interface ActiveServerServiceConsole {
  readonly serverId: string;
  readonly serverName: string;
  readonly state: ActiveServiceConsole;
}

export function ConnectedServersView({
  snapshot,
  preferences,
  columns = 3,
  demo,
  serversPort,
  terminal,
  onCopyText,
  renderTerminalSurface,
  renderLogs,
  renderTerminal,
  renderServiceConsole,
  onSaved,
  onPreferencesPatch,
  onGo,
  onContextualSidebarChange,
}: {
  readonly snapshot: Snapshot;
  readonly preferences?: Preferences;
  readonly columns?: number;
  readonly demo?: boolean;
  readonly serversPort?: PortableServersManagementPort;
  readonly terminal?: ClientTerminalPort;
  readonly onCopyText?: (text: string) => void;
  readonly renderTerminalSurface?: (props: ClientTerminalSurfaceProps) => ReactNode;
  readonly renderLogs?: (server: ServerSummaryRecord, demoLogs?: string) => ReactNode;
  readonly renderTerminal?: (server: ServerSummaryRecord) => ReactNode;
  readonly renderServiceConsole?: (props: {
    readonly serverId: string;
    readonly serverName: string;
    readonly consoleState: ActiveServiceConsole;
    readonly onChangeMode: (nextState: ActiveServiceConsole) => void;
    readonly onClose: () => void;
  }) => ReactNode;
  readonly onSaved?: () => void;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onGo?: (route: HomeRoute) => void;
  readonly onContextualSidebarChange?: (context: SidebarContextualNav | undefined) => void;
}) {
  const resolvedRenderLogs =
    renderLogs ??
    (renderTerminalSurface
      ? (server: ServerSummaryRecord, demoLogs?: string) => (
          <ClientLiveTerminal
            serverId={server.managedId ?? server.id}
            serverName={server.name}
            target={{ kind: 'hub-logs' }}
            demo={demo}
            demoLogs={demoLogs}
            terminal={terminal}
            onCopyText={onCopyText}
            renderSurface={renderTerminalSurface}
          />
        )
      : undefined);

  const resolvedRenderTerminal =
    renderTerminal ??
    (renderTerminalSurface
      ? (server: ServerSummaryRecord) => (
          <ClientLiveTerminal
            serverId={server.managedId ?? server.id}
            serverName={server.name}
            target={{ kind: 'shell' }}
            demo={demo}
            terminal={terminal}
            onCopyText={onCopyText}
            renderSurface={renderTerminalSurface}
          />
        )
      : undefined);

  const resolvedRenderServiceConsole =
    renderServiceConsole ??
    (renderTerminalSurface
      ? ({
          serverId,
          serverName,
          consoleState,
          onChangeMode,
          onClose,
        }: {
          readonly serverId: string;
          readonly serverName: string;
          readonly consoleState: ActiveServiceConsole;
          readonly onChangeMode: (nextState: ActiveServiceConsole) => void;
          readonly onClose: () => void;
        }) => (
          <ClientServiceConsoleModal
            serverId={serverId}
            serverName={serverName}
            consoleState={consoleState}
            demo={demo}
            terminal={terminal}
            onCopyText={onCopyText}
            onChangeMode={onChangeMode}
            onClose={onClose}
            renderSurface={renderTerminalSurface}
          />
        )
      : undefined);
  const [activeConsole, setActiveConsole] = useState<ActiveServerServiceConsole>();

  const rooms = useMemo<readonly ServerRoomOption[]>(
    () =>
      snapshot.areas
        .map((area) => ({ id: area.area_id, name: area.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [snapshot.areas],
  );

  const roomIcons = useMemo(
    () => mergeRoomIcons(snapshot.areas, preferences?.roomIcons),
    [preferences?.roomIcons, snapshot.areas],
  );

  const canManage = Boolean(demo || snapshot.user.is_admin);

  const saveServerPreference = (serverId: string, patch: ServerIdentityPatch) => {
    if (!onPreferencesPatch) return;
    const currentMap = preferences?.serverDevices ?? {};
    const prev = currentMap[serverId] ?? {};
    onPreferencesPatch({
      serverDevices: {
        ...currentMap,
        [serverId]: {
          ...prev,
          name: patch.name,
          areaId: patch.areaId ?? '',
          icon: patch.icon,
          ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
          ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
        },
      },
    });
  };

  return (
    <>
      <ServersManagementWorkspace
        columns={columns}
        demo={demo}
        canManage={canManage}
        contextualNavigation={Boolean(onContextualSidebarChange)}
        rooms={rooms}
        roomIcons={roomIcons}
        serverPreferences={preferences?.serverDevices}
        port={serversPort}
        onSaveServerPreference={onPreferencesPatch ? saveServerPreference : undefined}
        onOpenRoom={onGo ? (roomId) => onGo(`room:${roomId}`) : undefined}
        onSaved={onSaved}
        onInspectService={
          resolvedRenderServiceConsole
            ? (server: ServerSummaryRecord, service, mode) => {
                const targetId = server.managedId ?? server.id;
                setActiveConsole({
                  serverId: targetId,
                  serverName: server.name,
                  state: buildServiceConsoleRequest(
                    service.rawId ? { ...service, id: service.rawId } : service,
                    mode,
                  ),
                });
              }
            : undefined
        }
        renderLogs={resolvedRenderLogs}
        renderTerminal={resolvedRenderTerminal}
        onActiveServerChange={(selection) => {
          if (!onContextualSidebarChange) return;
          if (!selection) {
            onContextualSidebarChange(undefined);
            return;
          }
          const { server } = selection;
          onContextualSidebarChange(
            buildServerSidebarNav({
              name: server.name,
              kind: server.kind,
              managed: Boolean(server.managedId),
              hasNvr: Boolean(server.nvr?.hasNvr),
              canManage,
              status: resolveServerConnectionState(server),
              activeTab: selection.activeTab,
              onSelectTab: selection.onSelectTab,
              onBack: selection.onBack,
            }),
          );
        }}
      />
      {activeConsole &&
        resolvedRenderServiceConsole?.({
          serverId: activeConsole.serverId,
          serverName: activeConsole.serverName,
          consoleState: activeConsole.state,
          onChangeMode: (nextState) =>
            setActiveConsole((prev) => (prev ? { ...prev, state: nextState } : undefined)),
          onClose: () => setActiveConsole(undefined),
        })}
    </>
  );
}
