/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { switchServiceConsoleMode, type ActiveServiceConsole } from '@haus/core/transport';
import { pct } from '@kgx/ir';
import { KgxButton, KgxDialog, Row, Stack, Text } from '@kgx/ui';
import { UiIcon } from '../icon.js';

export type { ActiveServiceConsole };

export function ServiceConsoleModal({
  consoleState,
  className = 'service-terminal-dialog',
  onChangeMode,
  onClose,
  children,
}: {
  readonly consoleState: ActiveServiceConsole;
  readonly className?: string;
  readonly onChangeMode: (next: ActiveServiceConsole) => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  return (
    <KgxDialog
      size="lg"
      title={consoleState.title}
      className={className}
      backdrop="blur"
      scrollable
      onClose={onClose}
      footer={
        <Row justify="end" style={{ layout: { width: pct(100) } }}>
          <KgxButton id="service-console-done" variant="plain" onPress={onClose}>
            Done
          </KgxButton>
        </Row>
      }
    >
      <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
        {consoleState.containerId && (
          <Row align="center" gapPx={8} className="service-terminal-mode-bar">
            <KgxButton
              id="service-console-mode-logs"
              size="sm"
              variant={consoleState.target.kind === 'docker-logs' ? 'filled' : 'plain'}
              onPress={() => onChangeMode(switchServiceConsoleMode(consoleState, 'logs'))}
            >
              <UiIcon name="file-text" size={14} />
              <Text size={12.5}>Live logs</Text>
            </KgxButton>
            <KgxButton
              id="service-console-mode-terminal"
              size="sm"
              variant={consoleState.target.kind === 'docker-exec' ? 'filled' : 'plain'}
              disabled={!consoleState.running}
              onPress={() => onChangeMode(switchServiceConsoleMode(consoleState, 'terminal'))}
            >
              <UiIcon name="terminal" size={14} />
              <Text size={12.5}>Terminal</Text>
            </KgxButton>
          </Row>
        )}
        <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
          {children}
        </Stack>
      </Stack>
    </KgxDialog>
  );
}
