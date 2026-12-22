/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo } from 'react';
import { encodeQrPayload } from '@haus/client/qr';
import { TvHome, TvScreen, useTvSettings, type TvHomeProps } from '@haus/client/tv';
import { HAUS_DOM_HOST } from '@haus/ui/web';

const KEY = 'haus.tv';

/** Whether this browser is one on a TV, or a wall that is used like one. */
export const isTvWindow = (): boolean =>
  new URLSearchParams(window.location.search).get('tv') === '1';

/** The home for a remote or a keyboard with nothing but arrows, in a browser. */
export function WebTv({
  viewportSize,
  systemTheme,
  ...home
}: Omit<TvHomeProps, 'settings' | 'onSettings' | 'encodeQr'> & {
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly systemTheme: 'light' | 'dark';
}) {
  const store = useMemo(
    () => ({
      read: () => window.localStorage.getItem(KEY),
      write: (value: string) => window.localStorage.setItem(KEY, value),
    }),
    [],
  );
  const [settings, setSettings] = useTvSettings(store);
  return (
    <TvScreen
      host={HAUS_DOM_HOST}
      viewportSize={viewportSize}
      systemTheme={systemTheme}
      preferences={home.preferences}
    >
      <TvHome {...home} settings={settings} onSettings={setSettings} encodeQr={encodeQrPayload} />
    </TvScreen>
  );
}
