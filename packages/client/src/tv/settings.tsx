/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState } from 'react';
import type { Preferences } from '@haus/core/preferences';
import type { HomeSessionStatusInfo } from '@haus/ui/components';
import { colorToken } from '@kgx/ir';
import { RemoteButton, RemotePanel, RemoteSection, RemoteText } from '@kgx/ui';

const THEMES = [
  { value: 'system', label: 'Like the TV' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
] as const satisfies readonly { value: Preferences['theme']; label: string }[];

/** Signing out takes a second press, somewhere else. */
export function SignOutPanel({
  name,
  onSignOut,
  onClose,
}: {
  readonly name: string;
  readonly onSignOut: () => void;
  readonly onClose: () => void;
}) {
  return (
    <RemotePanel id="tv-sign-out" title="Sign out on this TV?" detail={name} onClose={onClose}>
      <RemoteText size={13} lines={4} color={colorToken('textSecondary')}>
        The home goes on as it is. This TV forgets it, and to come back it has to be let in again.
      </RemoteText>
      <RemoteSection>
        <RemoteButton id="tv-sign-out-cancel" label="Cancel" wide preferred onPress={onClose} />
        <RemoteButton
          id="tv-sign-out-confirm"
          label="Sign out"
          tone="danger"
          wide
          onPress={onSignOut}
        />
      </RemoteSection>
    </RemotePanel>
  );
}

export function SettingsPage({
  session,
  theme,
  cameras,
  version,
  onTheme,
  onCameras,
  onRefresh,
  onSignOut,
}: {
  readonly session: HomeSessionStatusInfo;
  readonly theme: Preferences['theme'];
  /** Whether this TV may show cameras, or nothing where there are none to show. */
  readonly cameras?: boolean;
  readonly version?: string;
  readonly onTheme: (theme: Preferences['theme']) => void;
  readonly onCameras: (allowed: boolean) => void;
  readonly onRefresh: () => void;
  readonly onSignOut: () => void;
}) {
  const [refreshed, setRefreshed] = useState(false);
  return (
    <>
      <RemoteSection title="Home">
        <RemoteText size={13} color={colorToken('textSecondary')}>
          {[session.statusText, session.url].filter(Boolean).join(' · ')}
        </RemoteText>
      </RemoteSection>
      <RemoteSection>
        <RemoteButton
          id="tv-refresh"
          label={refreshed ? 'Asked again' : 'Connect again'}
          preferred
          onPress={() => {
            setRefreshed(true);
            onRefresh();
          }}
        />
        <RemoteButton id="tv-sign-out-ask" label="Sign out" onPress={onSignOut} />
      </RemoteSection>
      <RemoteSection title="Appearance">
        {THEMES.map((option) => (
          <RemoteButton
            key={option.value}
            id={`tv-theme-${option.value}`}
            label={option.label}
            tone={option.value === theme ? 'filled' : 'plain'}
            onPress={() => onTheme(option.value)}
          />
        ))}
      </RemoteSection>
      {cameras !== undefined && (
        <RemoteSection title="Privacy">
          <RemoteButton
            id="tv-cameras-toggle"
            label={cameras ? 'Hide cameras on this TV' : 'Show cameras on this TV'}
            onPress={() => onCameras(!cameras)}
          />
        </RemoteSection>
      )}
      {version && (
        <RemoteText size={11} color={colorToken('textMuted')}>
          {`Haus ${version}`}
        </RemoteText>
      )}
    </>
  );
}
