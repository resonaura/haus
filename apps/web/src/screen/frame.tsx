/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState, type ReactNode } from 'react';
import { useDemoHomeState } from '@haus/client/home';
import { TvScreen } from '@haus/client/tv';
import { resolveDemoSceneKey } from '@haus/core/transport';
import { HAUS_DOM_HOST } from '@haus/ui/web';
import { version } from '../../package.json' with { type: 'json' };
import { WebTv } from '../components/tv.js';

export interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

/** The hub has the pictures of the demo home for all its pages, and a package has its own. */
const IMAGES = /^https?:$/.test(window.location.protocol) ? '/images' : './images';

const measure = (): ScreenSize => ({
  width: window.innerWidth || 1920,
  height: window.innerHeight || 1080,
});

export function useScreenSize(): ScreenSize {
  const [size, setSize] = useState(measure);
  useEffect(() => {
    const follow = () => setSize(measure());
    window.addEventListener('resize', follow, { passive: true });
    return () => window.removeEventListener('resize', follow);
  }, []);
  return size;
}

/** The pages before a home is open. They are dark, as a room with a TV often is. */
export function Plain({ children }: { readonly children: ReactNode }) {
  return (
    <TvScreen
      host={HAUS_DOM_HOST}
      viewportSize={useScreenSize()}
      preferences={{ theme: 'dark', liquidGlass: undefined }}
    >
      {children}
    </TvScreen>
  );
}

/** The demo home, which needs no hub. */
export function DemoScreen({ onLeave }: { readonly onLeave: () => void }) {
  const demo = useDemoHomeState();
  return (
    <WebTv
      {...demo}
      disabled={false}
      viewportSize={useScreenSize()}
      systemTheme="dark"
      sessionMeta={{ hasSession: false, statusText: 'Demo home', syncStatus: 'synced' }}
      version={version}
      demoPreview={(scene) => `${IMAGES}/${resolveDemoSceneKey(scene, 0)}.jpg`}
      onTheme={(theme) => demo.onPreferencesPatch({ theme })}
      onRefresh={() => undefined}
      onDisconnect={onLeave}
    />
  );
}
