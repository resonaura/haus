/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo, useState, type ReactNode } from 'react';
import type { Preferences } from '@haus/core/preferences';
import { isRecord } from '@haus/core/record';
import type { PortalPort, UiContentHost, UiHostAdapter } from '@kgx/host';
import { KgxUiProvider, type AdaptiveSource } from '@kgx/ui';
import type { TvSettings } from './home.js';

/** Where a TV keeps what is only about its own screen. */
export interface TvSettingsStore {
  read(): string | null | undefined;
  write(value: string): void;
}

const HIDDEN: TvSettings = { camerasShown: false };

function parse(stored: string | null | undefined): TvSettings {
  try {
    const value: unknown = JSON.parse(stored ?? '');
    return isRecord(value) ? { camerasShown: value.camerasShown === true } : HIDDEN;
  } catch {
    return HIDDEN;
  }
}

/** What this TV remembers. What cannot be read is the careful choice. */
export function useTvSettings(
  store: TvSettingsStore,
): readonly [TvSettings, (settings: TvSettings) => void] {
  const [settings, setSettings] = useState(() => parse(store.read()));
  return [
    settings,
    (next) => {
      setSettings(next);
      store.write(JSON.stringify(next));
    },
  ];
}

/** Tells KGX that this window is a TV, for a browser or a desktop that is used as one. */
const TV = {
  device: 'tv',
  input: { available: ['remote', 'keyboard'], active: 'remote', hover: false },
} as const;

/** The frame of everything on a TV: its size, its colours and how it is used. */
export function TvScreen({
  viewportSize,
  systemTheme = 'dark',
  preferences,
  host,
  contentHost,
  portal,
  adaptive,
  children,
}: {
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly systemTheme?: 'light' | 'dark';
  readonly preferences: Pick<Preferences, 'theme' | 'liquidGlass'>;
  readonly host?: UiHostAdapter;
  readonly contentHost?: UiContentHost;
  readonly portal?: PortalPort;
  /** What the platform knows by itself. Without it the window is taken for a TV. */
  readonly adaptive?: AdaptiveSource;
  readonly children: ReactNode;
}) {
  const facts = useMemo(() => adaptive ?? TV, [adaptive]);
  return (
    <KgxUiProvider
      host={host}
      contentHost={contentHost}
      portal={portal}
      adaptive={facts}
      mode={preferences.theme === 'system' ? systemTheme : preferences.theme}
      liquidGlass={preferences.liquidGlass}
      viewportWidth={viewportSize.width}
      viewportHeight={viewportSize.height}
    >
      {children}
    </KgxUiProvider>
  );
}
