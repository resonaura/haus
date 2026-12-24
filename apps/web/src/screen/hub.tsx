/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { TvOnboarding } from '@haus/client/tv';
import { defaults } from '@haus/core/preferences';
import { version } from '../../package.json' with { type: 'json' };
import { WebCameraVideo } from '../components/camera-video.js';
import { WebTv } from '../components/tv.js';
import { WebHubRuntime } from '../hub/runtime.js';
import type { WebRuntimeState } from '../hub/state.js';
import { hubOrigin, hubPage } from './address.js';
import { DemoScreen, Plain, useScreenSize } from './frame.js';
import type { ScreenInput } from './input/index.js';
import { followScreen } from './life.js';
import { screenName, type ScreenPlatform } from './platform.js';

/** Coming into the home of the hub that served this page. */
function Entrance({
  state,
  runtime,
  platform,
  onExploreDemo,
}: {
  readonly state: WebRuntimeState;
  readonly runtime: WebHubRuntime;
  readonly platform: ScreenPlatform;
  readonly onExploreDemo: () => void;
}) {
  const here = window.location.origin;
  const name = state.hub?.homeName ?? state.hub?.name ?? 'Haus';
  return (
    <Plain>
      <TvOnboarding
        servers={state.hub && !state.session ? [{ id: 'here', name, url: here }] : []}
        scanning={state.phase === 'checking' || state.phase === 'loading'}
        busy={state.busy}
        pairingUrl={state.pendingPairing ? here : null}
        error={state.error ?? state.notice}
        onScan={() => void runtime.start()}
        onConnect={({ address, code }) => {
          const origin = hubOrigin(address);
          if (code) void runtime.completePairing(code, screenName(platform));
          else if (origin && origin !== here) window.location.replace(hubPage(origin, Date.now()));
          else void runtime.startPairing(screenName(platform));
        }}
        onCancelPairing={() => void runtime.cancelPairing()}
        onExploreDemo={onExploreDemo}
      />
    </Plain>
  );
}

/** The home on a TV, from the hub that served the page. */
export function HubScreen({
  platform,
  input,
}: {
  readonly platform: ScreenPlatform;
  readonly input: ScreenInput;
}) {
  const [runtime] = useState(() => new WebHubRuntime());
  const [demo, setDemo] = useState(false);
  const state = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot);
  const size = useScreenSize();
  useEffect(() => {
    void runtime.start();
    return followScreen({ onAway: input.release, onStale: () => void runtime.start() });
  }, [input, runtime]);

  const { home, session } = state;
  const seen = home?.getSnapshot();
  const offline = seen?.offline ?? false;
  const url = window.location.origin;
  const streaming = useMemo(
    () => (session && !offline ? { hub: url, streams: runtime.streams } : undefined),
    [offline, runtime, session, url],
  );
  if (demo) return <DemoScreen onLeave={() => setDemo(false)} />;
  if (!session || !home || !seen?.snapshot)
    return (
      <Entrance
        state={state}
        runtime={runtime}
        platform={platform}
        onExploreDemo={() => setDemo(true)}
      />
    );
  return (
    <WebTv
      key={session.sessionId}
      snapshot={seen.snapshot}
      preferences={seen.preferences ?? defaults}
      capabilities={seen.capabilities}
      disabled={state.busy || offline}
      viewportSize={size}
      systemTheme="dark"
      sessionMeta={{
        hasSession: true,
        url,
        kind: 'haus-hub',
        statusText: offline ? 'Reconnecting' : 'Connected',
        syncStatus: seen.preferenceStatus,
      }}
      version={version}
      streaming={streaming}
      readCamera={runtime.readCameraSnapshot}
      renderCameraVideo={(video) => <WebCameraVideo {...video} />}
      onControl={(target, intent, value) => void home.controlDevice(target, intent, value)}
      onTheme={(theme) => void home.setTheme(theme)}
      onRefresh={() => void home.refresh()}
      onDisconnect={() => void runtime.logout()}
    />
  );
}
