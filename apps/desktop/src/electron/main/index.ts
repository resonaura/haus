/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard } from 'electron';
import { desktopLog } from '@haus/host/logging/logger';
import { openDesktopAppearance } from '../../platform/appearance.js';
import { failureReport, type FailureReport, type RecoveryInfo } from '../shared/recovery.js';
import { ElectronHostController } from './host.js';
import { openSafeExternalUrl } from './host-platform.js';
import { registerHausMediaScheme } from './media-protocol.js';
import { SecureStore } from './secure-store.js';
import { ElectronWindowChromeController } from './window-chrome.js';

registerHausMediaScheme();
app.setName('Haus');

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let hostController: ElectronHostController | null = null;
let chromeController: ElectronWindowChromeController | null = null;
let lastFailure: FailureReport = failureReport('startup');
let recoveryMode = false;

function buildRecoveryInfo(): RecoveryInfo {
  const version = app.getVersion();
  const ref = lastFailure.reference ?? '00000000';
  return {
    restartRequired: lastFailure.kind === 'gpu' || lastFailure.kind === 'main',
    diagnostic: `Haus ${version} (${process.platform}/${process.arch}) · ${lastFailure.kind}:${lastFailure.name ?? 'Error'}:${ref}`,
  };
}

function loadAppEntry(window: BrowserWindow): void {
  recoveryMode = false;
  const demo = process.argv.includes('--demo') || process.env.HAUS_ELECTRON_DEMO === '1';
  if (process.env.ELECTRON_RENDERER_URL) {
    const target = new URL(process.env.ELECTRON_RENDERER_URL);
    if (demo) target.searchParams.set('demo', '1');
    void window.loadURL(target.toString());
  } else {
    void window.loadFile(
      join(moduleDirectory, '../renderer/index.html'),
      demo ? { query: { demo: '1' } } : undefined,
    );
  }
}

function showRecovery(window: BrowserWindow, report: FailureReport): void {
  lastFailure = report;
  if (recoveryMode || window.isDestroyed()) return;
  recoveryMode = true;
  chromeController?.suspendForRecovery();
  if (process.env.ELECTRON_RENDERER_URL) {
    const recoveryUrl = new URL('recovery.html', process.env.ELECTRON_RENDERER_URL).toString();
    void window.loadURL(recoveryUrl);
  } else {
    void window.loadFile(join(moduleDirectory, '../renderer/recovery.html'));
  }
}

async function createMainWindow(): Promise<BrowserWindow> {
  const stateDir = app.getPath('userData');
  const store = new SecureStore(stateDir);
  const appearance = await openDesktopAppearance(stateDir).catch(() => ({
    theme: 'system' as const,
    save: async () => undefined,
  }));

  const chrome = new ElectronWindowChromeController();
  chromeController = chrome;
  const options = await chrome.prepareWindowOptions(join(moduleDirectory, '../preload/index.cjs'));
  const window = new BrowserWindow(options);
  chrome.attach(window);

  const host = new ElectronHostController(store, stateDir, appearance, chrome, {
    reportFailure: (report) => {
      lastFailure = report;
      desktopLog.warn(
        `Electron renderer failure reported (${report.kind}:${report.reference ?? '0'})`,
      );
    },
    getInfo: buildRecoveryInfo,
    performAction: async (action) => {
      if (action === 'copy') {
        clipboard.writeText(buildRecoveryInfo().diagnostic);
      } else if (action === 'reload' && !window.isDestroyed()) {
        loadAppEntry(window);
      } else if (action === 'restart') {
        app.relaunch();
        app.exit(0);
      } else if (action === 'close' && !window.isDestroyed()) {
        window.close();
      }
    },
  });
  hostController = host;
  await host.start(window);

  window.webContents.setWindowOpenHandler(({ url }) => {
    void openSafeExternalUrl(url).catch(() => undefined);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedDev =
      process.env.ELECTRON_RENDERER_URL &&
      targetUrl.startsWith(new URL(process.env.ELECTRON_RENDERER_URL).origin);
    const allowedFile = targetUrl.startsWith('file://');
    if (!allowedDev && !allowedFile) {
      event.preventDefault();
      void openSafeExternalUrl(targetUrl).catch(() => undefined);
    }
  });

  window.webContents.on('render-process-gone', (_event, details) => {
    desktopLog.warn(`Electron renderer gone: ${details.reason}`);
    if (details.reason !== 'clean-exit')
      showRecovery(window, failureReport('renderer', details.reason));
  });
  window.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) showRecovery(window, failureReport('load', `code_${code}`));
  });
  window.on('unresponsive', () => {
    desktopLog.warn('Electron window became unresponsive');
  });

  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) window.show();
  });

  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
    void host.dispose().catch(() => undefined);
    if (hostController === host) hostController = null;
  });

  loadAppEntry(window);
  return window;
}

const singleInstance =
  process.env.HAUS_ELECTRON_ALLOW_MULTI === '1' ? true : app.requestSingleInstanceLock();

if (!singleInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    mainWindow = await createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow().then((win) => {
          mainWindow = win;
        });
      }
    });
  });

  app.on('before-quit', () => {
    void hostController?.dispose().catch(() => undefined);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
