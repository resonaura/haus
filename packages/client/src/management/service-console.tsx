/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import {
  buildDemoServiceConsoleOutput,
  switchServiceConsoleMode,
  type ActiveServiceConsole,
  type ClientTerminalPort,
} from '@haus/core/transport';
import { ServiceConsoleModal } from '@haus/ui/components';
import { ClientLiveTerminal, type ClientTerminalSurfaceProps } from './live-terminal.js';

export function ClientServiceConsoleModal({
  serverId,
  serverName,
  consoleState,
  demo,
  terminal,
  onCopyText,
  onChangeMode,
  onClose,
  renderSurface,
}: {
  readonly serverId: string;
  readonly serverName: string;
  readonly consoleState: ActiveServiceConsole;
  readonly demo?: boolean;
  readonly terminal?: ClientTerminalPort;
  readonly onCopyText?: (text: string) => void;
  readonly onChangeMode: (next: ActiveServiceConsole) => void;
  readonly onClose: () => void;
  readonly renderSurface: (props: ClientTerminalSurfaceProps) => ReactNode;
}) {
  const readOnly = consoleState.target.kind !== 'docker-exec';

  return (
    <ServiceConsoleModal consoleState={consoleState} onChangeMode={onChangeMode} onClose={onClose}>
      <ClientLiveTerminal
        serverId={serverId}
        serverName={serverName}
        target={consoleState.target}
        demo={demo}
        demoLogs={demo ? buildDemoServiceConsoleOutput(serverName, consoleState) : undefined}
        terminal={terminal}
        heightPx={380}
        onCopyText={onCopyText}
        onSwitchToLogs={
          consoleState.containerId && !readOnly
            ? () => onChangeMode(switchServiceConsoleMode(consoleState, 'logs'))
            : undefined
        }
        renderSurface={renderSurface}
      />
    </ServiceConsoleModal>
  );
}
