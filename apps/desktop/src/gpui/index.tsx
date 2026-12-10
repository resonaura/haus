/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Sets Haus's Touch Bar identity before anything else reads it.
import '../platform/touchbar.js';
import '../platform/logging.js';
import { useEffect, useState } from 'react';
import {
  collectGarbageWhenIdle,
  render as gpuiRender,
  useWindowInsets,
  useWindowSize,
  type KeyEvent,
} from '@kgx/react';
import { MediaRuntime } from '@haus/media/pipeline';
import { HomeOnboardingFlow } from '@haus/ui/components';
import { TouchBarController } from '@kgx/touchbar';
import { TouchBarProvider } from '@kgx/touchbar/react';
import { openTouchBar } from '@kgx/touchbar/desktop';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { KgxUiProvider } from '@kgx/ui';
import { createGpuiPlatform, type GpuiPlatform } from './platform.js';
import { Preview } from './preview.js';
import {
  gpuiStateDirectory,
  openGpuiCredentialStore,
  type GpuiCredentialStore,
} from '../platform/credentials.js';
import { openDesktopHaptics, type DesktopHaptics } from '@kgx/haptics/desktop';
import { openDesktopAppearance } from '../platform/appearance.js';
import { probeInitialLinuxMaterial, probeSystemReducedTransparency } from '@kgx/platform-materials';
import {
  buildGpuiWindowOptions,
  resolveGpuiWindowControlsPlacement,
} from '../platform/window-controls.js';
import { readLinuxWindowControls } from '@kgx/platform-materials/linux';
import { GpuiHomeRuntime } from './home/runtime.js';
import { LiveHome } from './home/view.js';
import { CAMERA_STREAM_LIFECYCLE, HostCameraStreams } from '@haus/host/camera/streams';
import { upgradeCameraStreams, type CameraStreamUpgrade } from '@haus/media/stream';
import { GpuiWindow } from './window.js';
import { requireGpuiBun } from './bun.js';
import { resolveGpuiStartupOptions, resolveInitialGpuiSession } from './startup.js';
import { desktopLog } from '@haus/host/logging/logger';

interface GpuiSession {
  runtime: GpuiHomeRuntime;
  streams: HostCameraStreams;
  store: GpuiCredentialStore;
}

interface GpuiFeedback {
  haptics: DesktopHaptics;
  touchBar: TouchBarController;
  close(): void;
}

declare global {
  var hausGpuiFeedback: Promise<GpuiFeedback> | undefined;
  var hausGpuiPlatform: Promise<GpuiPlatform> | undefined;
  var hausGpuiSession: Promise<GpuiSession> | undefined;
  var hausGpuiStreamUpgrade: CameraStreamUpgrade<HostCameraStreams> | undefined;
  var hausGpuiWindow: GpuiWindow | undefined;
  var hausGpuiStopIdleGc: (() => void) | undefined;
}

const background = process.env.GPUIX_BACKGROUND === '1';
requireGpuiBun();
globalThis.hausGpuiStopIdleGc?.();
globalThis.hausGpuiStopIdleGc = collectGarbageWhenIdle();
if (process.argv.includes('--check-native')) {
  const { __napiBindingTarget, KazumiGXRenderer } = await import('@kgx/native');
  if (__napiBindingTarget !== 'native') throw new Error('Expected a native GPUIX addon.');
  new KazumiGXRenderer();
  console.log(`Haus GPUIX native ${process.platform}/${process.arch}`);
  process.exit(0);
}

const startup = resolveGpuiStartupOptions(process.argv, process.env);
const platform = await (globalThis.hausGpuiPlatform ??= createGpuiPlatform(background));

function openSession() {
  // Keep session and playback ownership in one place across Bun hot remounts.
  globalThis.hausGpuiSession ??= Promise.all([
    openDesktopAppearance(gpuiStateDirectory()),
    openGpuiCredentialStore(),
  ])
    .then(([appearance, store]) => {
      const runtime = new GpuiHomeRuntime(store, undefined, undefined, appearance, {
        openBrowser: platform.openExternal,
      });
      return {
        runtime,
        streams: new HostCameraStreams(new MediaRuntime(), runtime.createCameraViewer),
        store,
      };
    })
    .catch((error: unknown) => {
      globalThis.hausGpuiSession = undefined;
      throw error;
    });
  return globalThis.hausGpuiSession.then(async (session) => {
    session.streams = await upgradeCameraStreams(
      session.streams,
      CAMERA_STREAM_LIFECYCLE,
      () => new HostCameraStreams(new MediaRuntime(), session.runtime.createCameraViewer),
      (globalThis.hausGpuiStreamUpgrade ??= {}),
    );
    return session;
  });
}

const resolution = await resolveInitialGpuiSession({
  ...startup,
  hasExistingSession: Boolean(globalThis.hausGpuiSession),
  openSession,
  clearSessionCache: () => {
    globalThis.hausGpuiSession = undefined;
  },
});
const initial = resolution.initial;
const initialError = resolution.initialError;
if (initialError) desktopLog.warn(initialError);

const [initialLinuxMaterial, initialLinuxControls, reduceTransparency] = await Promise.all([
  process.platform === 'linux' ? probeInitialLinuxMaterial() : Promise.resolve(undefined),
  process.platform === 'linux'
    ? readLinuxWindowControls().catch(() => ({ enabled: false }))
    : Promise.resolve({ enabled: false }),
  probeSystemReducedTransparency(),
]);

const initialWindowOptions = buildGpuiWindowOptions({
  title: 'Haus',
  focus: !background,
  reduceTransparency,
  linuxMaterial: initialLinuxMaterial,
  linuxTrafficLights: initialLinuxControls.enabled,
});
const detectedWindowControls = resolveGpuiWindowControlsPlacement({
  platform: process.platform,
  titlebarTransparent: initialWindowOptions.titlebarTransparent,
  linuxTrafficLights: initialLinuxControls.enabled,
});

const isFirstWindowMount = !globalThis.hausGpuiWindow;
globalThis.hausGpuiWindow ??= new GpuiWindow(initialWindowOptions, undefined, {
  initialLinuxMaterial,
  reduceTransparency,
});
if (isFirstWindowMount) desktopLog.info(`Ready (${process.platform})`);
else desktopLog.info('Hot reload applied');
const window = globalThis.hausGpuiWindow;
if (initial) initial.streams.setWindowActive(() => window.renderer.isWindowActive());
const subscribeKeyDown = (listener: (event: KeyEvent) => void) => window.onWindowKeyDown(listener);

function openFeedback(): Promise<GpuiFeedback> {
  const active = () => !background && window.renderer.isWindowActive();
  return openDesktopHaptics(gpuiStateDirectory(), active).then((haptics) => {
    const touchBar = new TouchBarController(active);
    const nativeTouchBar = openTouchBar((id, revision) => touchBar.dispatch(id, revision), active);
    let scheduled = false,
      closed = false;
    const stop = touchBar.subscribe(() => {
      if (scheduled || closed) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (!closed) nativeTouchBar.update(touchBar.getSnapshot());
      });
    });
    return {
      haptics,
      touchBar,
      close() {
        if (closed) return;
        closed = true;
        stop();
        nativeTouchBar.close();
        touchBar.close();
        haptics.close();
      },
    };
  });
}
// One hardware/input owner across Bun hot remounts, like the window and home session.
const feedbackPromise = (globalThis.hausGpuiFeedback ??= openFeedback().catch((error: unknown) => {
  globalThis.hausGpuiFeedback = undefined;
  throw error;
}));
const feedback = await feedbackPromise;
const { haptics, touchBar } = feedback;
const windowPlatform: GpuiPlatform = {
  haptics,
  ...platform,
  windowControls: detectedWindowControls,
  toggleFullscreen: () => void window.controls.perform('fullscreen'),
  isFullscreen: () => window.isFullscreen(),
  openPaths: (options) => window.openPaths(options),
};

function Desktop() {
  const { width, height } = useWindowSize();
  const { effective: safeArea } = useWindowInsets();
  const [systemTheme, setSystemTheme] = useState(() => window.getSystemTheme());
  useEffect(() => {
    const timer = setInterval(() => setSystemTheme(window.getSystemTheme()), 1000);
    return () => clearInterval(timer);
  }, []);
  const [session, setSession] = useState(initial);
  const [showLive, setShowLive] = useState(resolution.showLive);
  const [error, setError] = useState(initialError);
  const [opening, setOpening] = useState(false);
  const [animateDemoEntrance, setAnimateDemoEntrance] = useState(false);
  useEffect(() => {
    if (opening || error) window.sidebar?.update(0, systemTheme === 'dark');
  }, [error, opening, systemTheme]);
  const connect = () => {
    if (session) {
      setShowLive(true);
      return;
    }
    setOpening(true);
    void openSession()
      .then(
        (opened) => {
          opened.streams.setWindowActive(() => window.renderer.isWindowActive());
          setSession(opened);
          setShowLive(true);
        },
        (error: unknown) => {
          setError(
            error instanceof Error ? error.message : 'The Hub session store is unavailable.',
          );
        },
      )
      .finally(() => setOpening(false));
  };
  if (session && showLive) {
    return (
      <LiveHome
        runtime={session.runtime}
        platform={windowPlatform}
        streams={session.streams}
        sidebar={window.sidebar}
        systemTheme={systemTheme}
        reducedTransparency={reduceTransparency}
        subscribeKeyDown={subscribeKeyDown}
        onExploreDemo={() => {
          setAnimateDemoEntrance(true);
          setShowLive(false);
        }}
      />
    );
  }
  if (opening || error) {
    return (
      <KgxUiProvider
        contentHost={HAUS_CONTENT_HOST}
        haptics={haptics}
        mode={systemTheme}
        reducedTransparency={reduceTransparency}
        viewportWidth={width}
        viewportHeight={height}
      >
        <HomeOnboardingFlow
          mode={opening ? 'opening' : 'error'}
          error={error}
          windowControls={windowPlatform.windowControls}
          fullscreen={windowPlatform.isFullscreen?.() ?? false}
          safeArea={safeArea}
          onBack={
            error
              ? () => {
                  setAnimateDemoEntrance(true);
                  setError(undefined);
                }
              : undefined
          }
          backLabel="Back to demo home"
        />
      </KgxUiProvider>
    );
  }
  return (
    <Preview
      platform={windowPlatform}
      sidebar={window.sidebar}
      subscribeKeyDown={subscribeKeyDown}
      onConnect={connect}
      systemTheme={systemTheme}
      reducedTransparency={reduceTransparency}
      animateEntrance={animateDemoEntrance}
    />
  );
}

window.mount(
  <KgxUiProvider
    contentHost={HAUS_CONTENT_HOST}
    haptics={haptics}
    mode="dark"
    reducedTransparency={reduceTransparency}
  >
    <TouchBarProvider port={touchBar}>
      <Desktop />
    </TouchBarProvider>
  </KgxUiProvider>,
  async () => {
    globalThis.hausGpuiStopIdleGc?.();
    globalThis.hausGpuiStopIdleGc = undefined;
    const session = await globalThis.hausGpuiSession?.catch(() => undefined);
    feedback.close();
    if (globalThis.hausGpuiFeedback === feedbackPromise) globalThis.hausGpuiFeedback = undefined;
    if (!session) return;
    try {
      await session.streams.close();
    } finally {
      session.runtime.dispose();
      await session.store.close().catch(() => undefined);
    }
  },
  gpuiRender,
);
