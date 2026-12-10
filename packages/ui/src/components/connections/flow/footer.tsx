/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ReactNode } from 'react';
import type { FlowStepRecord } from '@haus/core/transport';
import { colorToken, pct } from '@kgx/ir';
import { KgxButton, KgxSpinner, Row, Text, useKgxDialogClose } from '@kgx/ui';
import { UiIcon } from '../../icon.js';
import type { EcosystemPluginInstallInfo } from './plugin-install.js';

export function ConfigFlowDialogFooter({
  step,
  selectedPlugin,
  pluginLoading,
  pluginInstalled,
  unsupported,
  busy,
  submitLabel,
  activeMenuKey,
  primaryFg,
  onBackFromPlugin,
  onInstallPlugin,
  onSubmitForm,
  onSelectMenu,
  onClose,
}: {
  readonly step: FlowStepRecord | null;
  readonly selectedPlugin?: EcosystemPluginInstallInfo | null;
  readonly pluginLoading: boolean;
  readonly pluginInstalled: boolean;
  readonly unsupported: boolean;
  readonly busy: boolean;
  readonly submitLabel: string;
  readonly activeMenuKey: string;
  readonly primaryFg: string;
  readonly onBackFromPlugin?: () => void;
  readonly onInstallPlugin?: () => void;
  readonly onSubmitForm: () => void;
  readonly onSelectMenu: (optionKey: string) => void;
  readonly onClose: () => void;
}): ReactNode {
  const animatedClose = useKgxDialogClose() ?? onClose;
  const primaryLabel = (text: string) => (
    <Text
      size={12.5}
      style={{ typography: { color: colorToken('accentForeground'), weight: 600 } }}
    >
      {text}
    </Text>
  );

  if (selectedPlugin) {
    const rtLabel =
      selectedPlugin.runtime === 'hacs'
        ? 'HACS'
        : selectedPlugin.runtime === 'homebridge'
          ? 'Homebridge'
          : selectedPlugin.runtime === 'scrypted'
            ? 'Scrypted'
            : 'Docker';
    return (
      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        {onBackFromPlugin && !busy ? (
          <KgxButton id="plugin-install-back" variant="plain" size="sm" onPress={onBackFromPlugin}>
            <UiIcon name="arrow-left" size={14} />
            <Text size={12.5}>Back</Text>
          </KgxButton>
        ) : (
          <Row />
        )}
        <Row align="center" gapPx={8}>
          <KgxButton variant="plain" disabled={busy} onPress={animatedClose}>
            <Text size={12.5}>{pluginInstalled ? 'Done' : 'Cancel'}</Text>
          </KgxButton>
          {!pluginInstalled && (
            <KgxButton
              id="plugin-install-submit"
              variant="filled"
              disabled={busy || pluginLoading}
              onPress={() => onInstallPlugin?.()}
            >
              {busy ? (
                <KgxSpinner size={14} color={primaryFg} label="Installing" />
              ) : (
                <UiIcon name="plus" size={14} color={primaryFg} />
              )}
              {primaryLabel(
                busy
                  ? 'Installing…'
                  : selectedPlugin.runtime === 'hacs'
                    ? 'Download & configure'
                    : `Install ${rtLabel} driver`,
              )}
            </KgxButton>
          )}
        </Row>
      </Row>
    );
  }

  if (!step || unsupported) {
    return (
      <Row justify="end" style={{ layout: { width: pct(100) } }}>
        <KgxButton variant="plain" onPress={animatedClose}>
          <Text size={12.5}>Close</Text>
        </KgxButton>
      </Row>
    );
  }

  if (step.type === 'form') {
    return (
      <Row justify="end" gapPx={8} style={{ layout: { width: pct(100) } }}>
        <KgxButton variant="plain" disabled={busy} onPress={animatedClose}>
          <Text size={12.5}>Cancel</Text>
        </KgxButton>
        <KgxButton id="flow-submit" variant="filled" disabled={busy} onPress={onSubmitForm}>
          {primaryLabel(busy ? 'Working…' : submitLabel)}
        </KgxButton>
      </Row>
    );
  }

  if (step.type === 'menu') {
    return (
      <Row justify="end" gapPx={8} style={{ layout: { width: pct(100) } }}>
        <KgxButton variant="plain" disabled={busy} onPress={animatedClose}>
          <Text size={12.5}>Cancel</Text>
        </KgxButton>
        <KgxButton
          id="flow-menu-next"
          variant="filled"
          disabled={busy || !activeMenuKey}
          onPress={() => activeMenuKey && onSelectMenu(activeMenuKey)}
        >
          {primaryLabel(busy ? 'Opening…' : 'Next')}
          {!busy && <UiIcon name="arrow-right" size={14} color={primaryFg} />}
        </KgxButton>
      </Row>
    );
  }

  if (step.type === 'create_entry' || step.type === 'abort') {
    return (
      <Row justify="end" style={{ layout: { width: pct(100) } }}>
        <KgxButton id="flow-done" variant="filled" onPress={animatedClose}>
          {primaryLabel('Done')}
        </KgxButton>
      </Row>
    );
  }

  return (
    <Row justify="end" style={{ layout: { width: pct(100) } }}>
      <KgxButton variant="plain" onPress={animatedClose}>
        <Text size={12.5}>Cancel</Text>
      </KgxButton>
    </Row>
  );
}
