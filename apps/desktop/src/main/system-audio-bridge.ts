/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { app, Menu, nativeImage, powerMonitor, Tray, type BrowserWindow } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  acquireSingleOwnerPickerLease,
  AUDIO_OUTPUT_BINARY_NAME,
  MACOS_HAL_BUNDLE_NAME,
  MACOS_HAL_DEFAULT_UID,
  startSystemAudioNativeUplink,
  SystemAudioDriverLifecycle,
  type PickerOwnerLease,
  type SystemDriverStatusSnapshot,
} from '@haus/media/system-audio';
import { NATIVE_CHANNELS } from '../shared/native';

function resolveBundledMediaPaths(): {
  readonly nativeOutputBinary?: string;
  readonly bundledDriverPath?: string;
} {
  const candidates = [
    join(process.resourcesPath ?? '', 'media'),
    join(app.getAppPath(), 'out', 'media'),
    join(process.cwd(), 'out', 'media'),
    join(process.cwd(), '.cache', 'media-audio', `${process.platform}-${process.arch}`),
    join(process.cwd(), '..', '..', '.cache', 'media-audio', `${process.platform}-${process.arch}`),
  ];
  let nativeOutputBinary: string | undefined;
  let bundledDriverPath: string | undefined;
  for (const dir of candidates) {
    if (!dir) continue;
    const bin = join(dir, AUDIO_OUTPUT_BINARY_NAME);
    if (!nativeOutputBinary && existsSync(bin)) nativeOutputBinary = bin;
    const drv = join(dir, MACOS_HAL_BUNDLE_NAME);
    if (!bundledDriverPath && existsSync(drv)) bundledDriverPath = drv;
  }
  return { nativeOutputBinary, bundledDriverPath };
}

export interface DesktopSystemAudioBridge {
  probeStatus(): Promise<SystemDriverStatusSnapshot>;
  installDriver(confirmed: boolean): Promise<SystemDriverStatusSnapshot>;
  uninstallDriver(confirmed: boolean): Promise<SystemDriverStatusSnapshot>;
  selectDefault(): Promise<SystemDriverStatusSnapshot>;
  restoreDefault(): Promise<boolean>;
  dispose(): void;
}

export function installDesktopSystemAudioBridge(opts: {
  readonly window: () => BrowserWindow | null;
  readonly openWindow: () => void;
  readonly iconPath?: string;
  readonly handle: (channel: string, callback: (...args: unknown[]) => unknown) => void;
  readonly hubTarget?: () => { readonly url: string; readonly token: string } | null;
}): DesktopSystemAudioBridge {
  const paths = resolveBundledMediaPaths();
  const lifecycle = new SystemAudioDriverLifecycle({
    nativeOutputBinary: paths.nativeOutputBinary,
    bundledDriverPath: paths.bundledDriverPath,
  });

  let wasDefaultOutput = false;
  let lastSnapshot: SystemDriverStatusSnapshot | undefined;
  let tray: Tray | undefined;
  let nativeWatcher: ChildProcess | undefined;
  let fallbackTimer: ReturnType<typeof setInterval> | undefined;
  let pickerLease: PickerOwnerLease | undefined;
  let activeUplinkRouteId: string | undefined;
  let stopUplink: (() => void) | undefined;
  let uplinkFailure: string | undefined;

  const stopNativeUplink = () => {
    activeUplinkRouteId = undefined;
    uplinkFailure = undefined;
    if (stopUplink) {
      stopUplink();
      stopUplink = undefined;
    }
    if (lastSnapshot?.capture) {
      lastSnapshot = { ...lastSnapshot, capture: undefined };
      const win = opts.window();
      if (win && !win.isDestroyed())
        win.webContents.send(NATIVE_CHANNELS.event, {
          type: 'system-audio-default-changed',
          status: lastSnapshot,
        });
    }
  };

  const syncNativeUplink = (routeId?: string) => {
    const clean =
      typeof routeId === 'string' && routeId.trim().length > 0 && !/[\s/?#]/.test(routeId.trim())
        ? routeId.trim()
        : undefined;
    if (!clean || !wasDefaultOutput) {
      stopNativeUplink();
      return;
    }
    if (activeUplinkRouteId === clean && stopUplink) return;
    stopNativeUplink();
    activeUplinkRouteId = clean;
    stopUplink = startSystemAudioNativeUplink({
      routeId: clean,
      driverUid: MACOS_HAL_DEFAULT_UID,
      nativeOutputBinary: paths.nativeOutputBinary,
      batchMs: 20,
      maxQueuedBatches: 3,
      hubTarget: opts.hubTarget,
      onDiagnostics: (capture) => {
        if (!lastSnapshot) return;
        uplinkFailure = undefined;
        lastSnapshot = { ...lastSnapshot, capture, lastError: undefined };
        const win = opts.window();
        if (win && !win.isDestroyed())
          win.webContents.send(NATIVE_CHANNELS.event, {
            type: 'system-audio-default-changed',
            status: lastSnapshot,
          });
      },
      onError: (err) => {
        uplinkFailure = err instanceof Error ? err.message : String(err);
        const win = opts.window();
        if (win && !win.isDestroyed()) {
          win.webContents.send(NATIVE_CHANNELS.event, {
            type: 'system-audio-default-changed',
            status: {
              ...(lastSnapshot ?? {
                platform: process.platform,
                state: 'degraded',
                coreAudioPresent: true,
                isDefaultOutput: wasDefaultOutput,
              }),
              state: 'degraded',
              capture: undefined,
              lastError: uplinkFailure,
            },
          });
        }
      },
    });
  };

  const wakeDestinationPicker = async (snapshot: SystemDriverStatusSnapshot) => {
    // Coordinate single-owner picker ownership so Electron & GPUIX never pop competing pickers
    if (!pickerLease?.acquired) {
      pickerLease = await acquireSingleOwnerPickerLease('electron').catch(() => undefined);
    }
    if (pickerLease && !pickerLease.acquired) return;
    opts.openWindow();
    const win = opts.window();
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send(NATIVE_CHANNELS.event, {
        type: 'system-audio-default-changed',
        status: snapshot,
      });
    }
  };

  const applyProbeSnapshot = (snap: SystemDriverStatusSnapshot) => {
    snap = {
      ...snap,
      ...(stopUplink && lastSnapshot?.capture ? { capture: lastSnapshot.capture } : {}),
      ...(uplinkFailure ? { state: 'degraded', capture: undefined, lastError: uplinkFailure } : {}),
    };
    lastSnapshot = snap;
    if (!wasDefaultOutput && snap.isDefaultOutput) {
      wasDefaultOutput = true;
      void wakeDestinationPicker(snap);
    } else if (wasDefaultOutput && !snap.isDefaultOutput) {
      wasDefaultOutput = false;
      stopNativeUplink();
      const win = opts.window();
      if (win && !win.isDestroyed()) {
        win.webContents.send(NATIVE_CHANNELS.event, {
          type: 'system-audio-default-changed',
          status: snap,
        });
      }
    }
    updateTrayMenu();
    return snap;
  };

  const refreshAndNotify = async (): Promise<SystemDriverStatusSnapshot> => {
    const snap = await lifecycle.probeStatus(false);
    return applyProbeSnapshot(snap);
  };

  const updateTrayMenu = () => {
    if (!tray) return;
    const menu = Menu.buildFromTemplate([
      {
        label: lastSnapshot?.isDefaultOutput
          ? 'Haus Audio: Active Output'
          : lastSnapshot?.coreAudioPresent
            ? 'Haus Audio: Ready'
            : 'Haus Audio: Driver Not Installed',
        enabled: false,
      },
      { type: 'separator' },
      {
        label: 'Choose Speakers & Receivers…',
        click: () => {
          if (lastSnapshot) void wakeDestinationPicker(lastSnapshot);
        },
      },
      {
        label: 'Restore Previous OS Audio Output',
        enabled: Boolean(lifecycle.getSavedPreviousDefaultUid()),
        click: () => {
          void lifecycle.restorePreviousDefaultOutput().then(() => refreshAndNotify());
        },
      },
    ]);
    tray.setContextMenu(menu);
  };

  try {
    if (app.isReady() && opts.iconPath && existsSync(opts.iconPath)) {
      const img = nativeImage.createFromPath(opts.iconPath).resize({ width: 16, height: 16 });
      tray = new Tray(img);
      tray.setToolTip('Haus Audio');
      tray.on('click', () => {
        opts.openWindow();
        const win = opts.window();
        win?.show();
        win?.focus();
      });
      updateTrayMenu();
    }
  } catch {
    tray = undefined;
  }

  // Acquire single-owner picker lease on launch & start OS-appropriate native watcher/runtime
  void acquireSingleOwnerPickerLease('electron')
    .then((lease) => {
      pickerLease = lease;
    })
    .catch(() => undefined);

  if (process.platform === 'linux') {
    // Wire Linux deduplicated virtual sink startup (PipeWire / PulseAudio / JACK / ALSA)
    void lifecycle
      .ensureLinuxRuntimeReady()
      .then((s) => applyProbeSnapshot(s))
      .catch(() => undefined);
  } else if (process.platform === 'darwin' && paths.nativeOutputBinary) {
    // Prefer event-driven CoreAudio AudioObjectAddPropertyListenerBlock watcher (zero polling)
    try {
      const watcher = spawn(
        paths.nativeOutputBinary,
        ['--watch-macos-default', MACOS_HAL_DEFAULT_UID],
        { stdio: ['pipe', 'pipe', 'ignore'], shell: false },
      );
      nativeWatcher = watcher;
      let lineBuf = '';
      watcher.stdout?.on('data', (chunk: Buffer) => {
        lineBuf += chunk.toString('utf8');
        for (;;) {
          const nl = lineBuf.indexOf('\n');
          if (nl < 0) break;
          const line = lineBuf.slice(0, nl).trim();
          lineBuf = lineBuf.slice(nl + 1);
          if (!line) continue;
          try {
            const payload = JSON.parse(line) as {
              present?: boolean;
              isDefaultOutput?: boolean;
              defaultOutputUid?: string;
              sampleRate?: number;
            };
            void refreshAndNotify().catch(() => {
              applyProbeSnapshot({
                platform: 'darwin',
                state: payload.present ? 'installed-idle' : 'not-installed',
                coreAudioPresent: Boolean(payload.present),
                isDefaultOutput: Boolean(payload.isDefaultOutput),
                defaultOutputUid: payload.defaultOutputUid,
                sampleRate: payload.sampleRate,
                checkedAtMs: Date.now(),
              });
            });
          } catch {
            // Ignore non-JSON diagnostic line
          }
        }
      });
      watcher.once('exit', () => {
        nativeWatcher = undefined;
      });
    } catch {
      fallbackTimer = setInterval(() => void refreshAndNotify().catch(() => undefined), 5000);
      fallbackTimer.unref();
    }
  } else {
    fallbackTimer = setInterval(() => void refreshAndNotify().catch(() => undefined), 5000);
    fallbackTimer.unref();
  }

  const onResume = () => {
    void refreshAndNotify().catch(() => undefined);
  };
  try {
    powerMonitor.on('resume', onResume);
  } catch {
    // Safe in headless tests without Electron powerMonitor
  }

  opts.handle(NATIVE_CHANNELS.systemAudioStatus, () => refreshAndNotify());
  opts.handle(NATIVE_CHANNELS.systemAudioInstall, async (confirmed) => {
    const res = await lifecycle.installDriver(confirmed === true);
    return applyProbeSnapshot(res);
  });
  opts.handle(NATIVE_CHANNELS.systemAudioUninstall, async (confirmed) => {
    const res = await lifecycle.uninstallDriver(confirmed === true);
    return applyProbeSnapshot(res);
  });
  opts.handle(NATIVE_CHANNELS.systemAudioSelectDefault, async () => {
    const res = await lifecycle.switchOsDefaultToHausAudio();
    wasDefaultOutput = res.isDefaultOutput;
    return applyProbeSnapshot(res);
  });
  opts.handle(NATIVE_CHANNELS.systemAudioRestoreDefault, async () => {
    const restored = await lifecycle.restorePreviousDefaultOutput();
    await refreshAndNotify();
    return restored;
  });
  opts.handle(NATIVE_CHANNELS.systemAudioSetActiveRoute, async (routeId) => {
    await refreshAndNotify().catch(() => undefined);
    syncNativeUplink(typeof routeId === 'string' ? routeId : undefined);
  });

  return {
    probeStatus: () => refreshAndNotify(),
    installDriver: (confirmed) => lifecycle.installDriver(confirmed),
    uninstallDriver: (confirmed) => lifecycle.uninstallDriver(confirmed),
    selectDefault: () => lifecycle.switchOsDefaultToHausAudio(),
    restoreDefault: () => lifecycle.restorePreviousDefaultOutput(),
    dispose() {
      stopNativeUplink();
      try {
        powerMonitor.removeListener('resume', onResume);
      } catch {
        // Ignore
      }
      if (nativeWatcher) {
        nativeWatcher.stdin?.end();
        nativeWatcher.kill('SIGTERM');
        nativeWatcher = undefined;
      }
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = undefined;
      }
      void lifecycle.stopLinuxRuntime().catch(() => undefined);
      void pickerLease?.release().catch(() => undefined);
      pickerLease = undefined;
      tray?.destroy();
      tray = undefined;
    },
  };
}
