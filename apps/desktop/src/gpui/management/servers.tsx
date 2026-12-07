/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ConnectedServersView } from '@haus/client/management';
import type { Preferences } from '@haus/core/preferences';
import type { Snapshot } from '@haus/ha/types';
import type { HostSystemPorts } from '@haus/host/runtime/servers-port';
import type { HomeRoute, SidebarContextualNav } from '@haus/ui/components';
import { GpuiXtermTerminal } from '@haus/ui/gpui';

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
      terminal={system?.terminal}
      onCopyText={onCopyText}
      onSaved={onSaved}
      onPreferencesPatch={onPreferencesPatch}
      onGo={onGo}
      onContextualSidebarChange={onContextualSidebarChange}
      renderTerminalSurface={(surface) => (
        <GpuiXtermTerminal
          key={surface.surfaceKey}
          id={surface.id}
          terminalRef={surface.terminalRef}
          readOnly={surface.readOnly}
          convertEol={surface.convertEol}
          autoFocus={surface.autoFocus}
          onData={surface.onData}
          onResize={surface.onResize}
          onOpenSearch={surface.onOpenSearch}
          onCopyText={surface.onCopyText}
          style={{ height: surface.heightPx, borderRadius: 13 }}
        />
      )}
    />
  );
}
