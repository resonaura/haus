/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { app, BrowserWindow, session, shell, nativeTheme, protocol } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DESKTOP_TRAFFIC_LIGHT_POSITION, DESKTOP_WINDOW_BOUNDS } from '@haus/ui/tokens';
import { HomeAssistantConnection } from '@haus/ha/native/connection';
import { HubConnection } from './hub/connection';
import { NativeConnection } from './hub/router';
import { registerNativeIpc } from './ipc';
import { SecureStore } from './secure-store';
import {
  NATIVE_CHANNELS,
  type NativeEvent,
  type WindowChrome,
  type TrafficLightArtwork,
} from '../shared/native';
import { NativeSidebarMaterial } from './sidebar-material';
import { HausHelper } from './helper';
import { createCameraHelper } from './camera/helper.js';
import { CameraWarmSessions } from './camera/warm.js';
import { LinuxShellMaterial } from './linux-shell-material';
import {
  applyWindowsAcrylicFallback,
  applyWindowsRoundedCorners,
  windowsAcrylicMode,
} from './windows-acrylic';
import { readLinuxWindowControls, watchKiwiControls } from './linux-window-controls';
import { AppRecovery } from './app-recovery';
import { RecoveryDiagnostics } from './recovery-diagnostics';
import { failureReport } from '../shared/recovery';
import { suspendWindowsAcrylic } from './windows-acrylic';
import { desktopLog, hubConnLog } from './logging/logger';

// Keep Electron's secure-storage identity stable across the Haus rebrand. The existing
// encrypted session was created under the package name `haus`; changing this before the
// first safeStorage call makes macOS look up a different Keychain item.
app.setName('haus');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'haus-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const developmentIcon = join(moduleDirectory, '../../build/icon.png');
let mainWindow: BrowserWindow | null = null;
let openHausWindow: (() => void) | undefined;
let connection: NativeConnection | undefined;
let sidebarMaterial: NativeSidebarMaterial | undefined;
let linuxShellMaterial: LinuxShellMaterial | undefined;
let windowsAcrylicEnabled = false;
let helper: HausHelper | undefined;
let cameras: CameraWarmSessions | undefined;
let kiwi = false;
let trafficLights: TrafficLightArtwork | undefined;
let stopKiwi: (() => void) | undefined;
let quitting = false;
function windowChrome(): WindowChrome {
  return {
    platform: ['darwin', 'win32', 'linux'].includes(process.platform)
      ? (process.platform as WindowChrome['platform'])
      : 'other',
    controls:
      process.platform === 'darwin'
        ? 'native-left'
        : process.platform === 'win32'
          ? 'native-right'
          : kiwi
            ? 'traffic-left'
            : 'custom-right',
    maximized: mainWindow?.isMaximized() ?? false,
    fullscreen: mainWindow?.isFullScreen() ?? false,
    focused: mainWindow?.isFocused() ?? false,
    ...(process.platform === 'linux' && trafficLights ? { trafficLights } : {}),
  };
}
function publishWindowChrome() {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send(NATIVE_CHANNELS.event, { type: 'window', state: windowChrome() });
}
type AppTheme = 'light' | 'dark';
let currentTheme: AppTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
let appearanceSource: 'system' | AppTheme = 'system';
const rendererPath = join(moduleDirectory, '../renderer/index.html');
const rendererUrl = new URL(process.env.ELECTRON_RENDERER_URL || pathToFileURL(rendererPath).href)
  .href;
let recoveryDiagnostics: RecoveryDiagnostics | undefined;
const recovery = new AppRecovery({
  logMainFailure: (value) => {
    recoveryDiagnostics ??= new RecoveryDiagnostics(join(app.getPath('userData'), 'logs'));
    recoveryDiagnostics.write(value);
  },
  window: () => (quitting ? null : mainWindow),
  rendererUrl,
  recoveryUrl: new URL('recovery.html', rendererUrl).href,
  stopTalk: () => helper?.stopTalk(),
  stopApp: () => {
    void cameras?.close().catch(() => desktopLog.warn('Camera shutdown remains unconfirmed.'));
    helper?.clear();
    connection?.dispose();
  },
  suspend: () => {
    const window = mainWindow;
    if (!window || window.isDestroyed()) return;
    sidebarMaterial?.update(0);
    if (process.platform === 'darwin') window.setVibrancy(null);
    if (process.platform === 'win32') suspendWindowsAcrylic(window);
    window.setBackgroundColor('#0c0c0c');
  },
  restore: () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    sidebarMaterial?.dispose();
    mainWindow.setBackgroundColor('#00000000');
    if (process.platform === 'darwin') mainWindow.setVibrancy('sidebar');
    sidebarMaterial = new NativeSidebarMaterial(mainWindow, currentTheme);
    applyNativeAppearance(appearanceSource);
    publishSidebarMaterial();
  },
});

function applyNativeAppearance(source: 'system' | AppTheme): void {
  appearanceSource = source;
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  currentTheme = theme;
  if (recovery.active) return;
  sidebarMaterial?.setTheme(theme);
  const dark = theme === 'dark';
  if (process.platform !== 'darwin') mainWindow?.setBackgroundColor('#00000000');
  if (process.platform === 'win32' && mainWindow && !mainWindow.isDestroyed()) {
    windowsAcrylicEnabled = applyWindowsAcrylicFallback(
      mainWindow,
      process.getSystemVersion(),
      undefined,
      dark,
    );
    applyWindowsRoundedCorners(mainWindow, process.getSystemVersion());
  }
  if (process.platform === 'win32') {
    mainWindow?.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: dark ? '#F4F4F4' : '#333333',
      height: 44,
    });
  }
}

function currentSidebarMaterial() {
  if (process.platform === 'darwin') return sidebarMaterial?.material ?? 'vibrancy';
  if (process.platform === 'win32') return windowsAcrylicEnabled ? 'acrylic' : 'none';
  if (process.platform === 'linux') return linuxShellMaterial?.material ?? 'none';
  return 'none';
}

function publishSidebarMaterial(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(NATIVE_CHANNELS.event, {
      type: 'appearance',
      sidebarMaterial: currentSidebarMaterial(),
    });
  }
}

function createWindow(onFirstShown?: () => void): void {
  const dark = currentTheme === 'dark';
  const window = new BrowserWindow({
    title: 'Haus',
    ...(process.env.ELECTRON_RENDERER_URL && process.platform !== 'darwin'
      ? { icon: developmentIcon }
      : {}),
    width: DESKTOP_WINDOW_BOUNDS.width,
    height: DESKTOP_WINDOW_BOUNDS.height,
    minWidth: DESKTOP_WINDOW_BOUNDS.minWidth,
    minHeight: DESKTOP_WINDOW_BOUNDS.minHeight,
    show: false,
    roundedCorners: true,
    backgroundColor: '#00000000',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          transparent: true,
          trafficLightPosition: { ...DESKTOP_TRAFFIC_LIGHT_POSITION },
          vibrancy: 'sidebar' as const,
          visualEffectState: 'active' as const,
        }
      : process.platform === 'win32'
        ? {
            frame: false,
            thickFrame: windowsAcrylicMode(process.getSystemVersion()) === 'electron',
            transparent: false,
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: '#00000000',
              symbolColor: dark ? '#F4F4F4' : '#333333',
              height: 44,
            },
            ...(windowsAcrylicMode(process.getSystemVersion()) === 'electron'
              ? { backgroundMaterial: 'acrylic' as const }
              : {}),
          }
        : {
            frame: false,
            ...(process.platform === 'linux' ? { transparent: true } : {}),
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: false,
          }),
    webPreferences: {
      preload: join(moduleDirectory, '../preload/index.mjs'),
      contextIsolation: true,
      nodeIntegration: false,
      // Electron's Node ESM preload loader requires an unsandboxed preload.
      // The renderer still has no Node access; all native calls use the audited bridge.
      sandbox: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false,
    },
  });
  mainWindow = window;
  const stopCameraViews = () => {
    helper?.stopTalk();
    void cameras?.close().catch(() => desktopLog.warn('Camera view release remains unconfirmed.'));
  };
  window.webContents.on('render-process-gone', stopCameraViews);
  window.on('closed', stopCameraViews);
  const windowSidebarMaterial = new NativeSidebarMaterial(window, currentTheme);
  sidebarMaterial = windowSidebarMaterial;
  recovery.attach(window);
  if (process.platform === 'win32') applyNativeAppearance(appearanceSource);
  window.once('ready-to-show', () => {
    if (window.isDestroyed() || mainWindow !== window) return;
    window.show();
    onFirstShown?.();
    if (process.platform === 'win32') {
      applyNativeAppearance(appearanceSource);
      publishSidebarMaterial();
    }
  });
  if (process.platform === 'win32') {
    const reapply = () => {
      applyNativeAppearance(appearanceSource);
      publishSidebarMaterial();
    };
    window.on('restore', reapply);
    window.on('unmaximize', reapply);
  }
  window.webContents.on('did-finish-load', publishSidebarMaterial);
  window.webContents.on('did-finish-load', publishWindowChrome);
  window.on('maximize', publishWindowChrome);
  window.on('unmaximize', publishWindowChrome);
  window.on('enter-full-screen', publishWindowChrome);
  window.on('leave-full-screen', publishWindowChrome);
  window.on('focus', publishWindowChrome);
  window.on('blur', publishWindowChrome);
  window.on('closed', () => {
    windowSidebarMaterial.dispose();
    if (sidebarMaterial === windowSidebarMaterial) sidebarMaterial = undefined;
    if (mainWindow === window) mainWindow = null;
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  void window.loadURL(rendererUrl).catch(() => recovery.show(failureReport('load')));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!mainWindow) {
      openHausWindow?.();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  void app.whenReady().then(async () => {
    const existingUserDataPath = app.getPath('userData');
    let releaseStartup!: () => void;
    const startupReady = new Promise<void>((resolve) => {
      releaseStartup = resolve;
    });
    app.setAppUserModelId('app.haus.desktop');
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(
        contents === mainWindow?.webContents &&
          permission === 'media' &&
          'mediaTypes' in details &&
          Array.isArray(details.mediaTypes) &&
          details.mediaTypes.length > 0 &&
          details.mediaTypes.every((type: string) => type === 'audio'),
      ),
    );
    session.defaultSession.setPermissionCheckHandler(
      (contents, permission, _origin, details) =>
        contents === mainWindow?.webContents &&
        permission === 'media' &&
        details.mediaType === 'audio',
    );
    const store = new SecureStore(app.getPath('userData'));
    const preferences: Record<string, unknown> = await store.getPreferences().catch(() => ({}));
    applyNativeAppearance(
      preferences.theme === 'dark' || preferences.theme === 'light' ? preferences.theme : 'system',
    );
    nativeTheme.on('updated', () => applyNativeAppearance(appearanceSource));
    if (process.platform === 'linux') {
      const controls = await readLinuxWindowControls();
      kiwi = controls.enabled;
      trafficLights = controls.trafficLights;
      stopKiwi = watchKiwiControls((value, artwork) => {
        if (kiwi !== value || trafficLights?.identity !== artwork?.identity) {
          kiwi = value;
          trafficLights = artwork;
          publishWindowChrome();
        }
      });
      linuxShellMaterial = new LinuxShellMaterial(publishSidebarMaterial);
      await linuxShellMaterial.start();
    }
    const emitNative = (event: NativeEvent): void => {
      if (event.type === 'connection' && event.status === 'disconnected') helper?.clear();
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(NATIVE_CHANNELS.event, event);
    };
    connection = new NativeConnection(
      new HomeAssistantConnection(
        store,
        emitNative,
        (url) => shell.openExternal(url),
        startupReady,
      ),
      new HubConnection(store, emitNative),
    );
    const recordingHelper = new HausHelper(
      connection,
      (event) => {
        if (event.type === 'helper-live' && event.online && connection?.isHub) {
          if (event.topic === 'devices' && event.stateChanges && !event.registryChanged) {
            connection.applyHubStateChanges(event.stateChanges);
          } else if (['devices', 'scenes', 'apps', 'home'].includes(event.topic ?? '')) {
            void connection
              .refreshHub(Boolean(event.registryChanged) || event.topic === 'scenes')
              .catch((err) =>
                hubConnLog.warnThrottled('live-refresh', 'Live refresh deferred', 15_000, err),
              );
          }
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          const forward =
            event.type === 'helper-live' && event.stateChanges
              ? { ...event, stateChanges: undefined }
              : event;
          mainWindow.webContents.send(NATIVE_CHANNELS.event, forward);
        }
      },
      store,
    );
    helper = recordingHelper;
    const cameraSessions = new CameraWarmSessions({
      currentHub: () => connection?.serverUrl,
      canRetain: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
      createViewer: (hub) => {
        if (!connection) throw new Error('Connect to a home first.');
        return createCameraHelper(connection, hub);
      },
      onError: () => desktopLog.warn('Camera warm session requires recovery.'),
      onInterrupted: (id) => emitNative({ type: 'camera-warm', id }),
    });
    cameras = cameraSessions;
    app.once('before-quit', () => {
      void cameraSessions
        .close()
        .catch(() => desktopLog.warn('Camera release remains unconfirmed on quit.'));
    });
    app.once('before-quit', () => recordingHelper.clear());
    protocol.handle('haus-media', async (request) => {
      try {
        return await (
          new URL(request.url).hostname === 'streams' ? cameraSessions : recordingHelper
        ).media(request.url, request.headers.get('Range'), request.signal);
      } catch {
        return new Response('Recording unavailable', { status: 503 });
      }
    });
    registerNativeIpc(
      () => mainWindow,
      connection,
      store,
      rendererUrl,
      applyNativeAppearance,
      (width) => {
        if (process.platform === 'darwin') return sidebarMaterial?.update(width) ?? 'vibrancy';
        return currentSidebarMaterial();
      },
      recordingHelper,
      cameraSessions,
      windowChrome,
      () => recovery.active,
      () => openHausWindow?.(),
      developmentIcon,
    );
    // Restore the legacy storage path only after a window frame is visible. Session
    // reads await this gate so a Keychain prompt cannot hold a hidden window hostage.
    // Keep app.getName() as `haus` for safeStorage compatibility with existing sessions;
    // the packaged productName and BrowserWindow title provide the visible Haus branding.
    let startupReleased = false;
    const releaseStartupAfterVisible = () => {
      if (startupReleased) return;
      startupReleased = true;
      setTimeout(() => {
        app.setPath('userData', existingUserDataPath);
        releaseStartup();
      }, 80);
    };
    openHausWindow = () => createWindow(releaseStartupAfterVisible);
    desktopLog.info(`Ready (${process.platform})`);
    openHausWindow();
    process.on('uncaughtException', (error) => recovery.mainFailure(error));
    app.on('child-process-gone', (_event, details) => {
      if (details.type === 'GPU' && details.reason !== 'clean-exit')
        recovery.show(failureReport('gpu', details.reason));
    });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openHausWindow?.();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    quitting = true;
    connection?.dispose();
    linuxShellMaterial?.dispose();
    stopKiwi?.();
  });
}
