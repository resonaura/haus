/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  ipcMain,
  session,
  shell,
  type IpcMainInvokeEvent,
  type IpcMainEvent,
} from 'electron';
import { createWriteStream } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NATIVE_CHANNELS, type SidebarMaterial, type WindowChrome } from '../shared/native';
import { packIpcError } from '../shared/ipc-envelope';
import { logIpcError } from './logging/logger';
import type { NativeConnection } from './hub/router';
import { cancelDiscovery, discoverServers, type DiscoveryOptions } from './discovery';
import { cancelHausNvrDiscovery, discoverHausNvrNodes } from './nvr-discovery';
import type { SecureStore } from './secure-store';
import type { HausHelper } from './helper';
import type { CameraWarmSessions } from './camera/warm.js';
import { validateExternalUrl, validatePreferences, validateRequest } from './validation';
import { installDesktopPlatform } from './platform/index.js';
import { installDesktopSystemAudioBridge } from './system-audio-bridge';
import { CameraDiagnostics } from './camera-diagnostics';
import { HelperDiagnostics } from './helper-diagnostics';
import { HausTerminalClient } from '@haus/ipc/client';
import { ServerSshStore } from './server-ssh-store';
import { ServerTerminals } from './server-terminal';
import { HubKeyStore } from './terminal/hub-key-store';
import type {
  ServerSshTerminalOpen,
  ServerTerminalEvent,
  ServerTerminalOpen,
} from '../shared/terminal';

const addonWindows = new Map<string, BrowserWindow>();

export function registerNativeIpc(
  window: () => BrowserWindow | null,
  connection: NativeConnection,
  store: SecureStore,
  rendererUrl: string,
  setAppearance: (theme: 'system' | 'light' | 'dark') => void,
  updateSidebarMaterial: (width: unknown) => SidebarMaterial,
  helper: HausHelper,
  cameras: CameraWarmSessions,
  windowChrome: () => WindowChrome,
  recovering: () => boolean = () => false,
  openWindow: () => void = () => undefined,
  iconPath?: string,
): void {
  const assertSender = (event: IpcMainInvokeEvent | IpcMainEvent): void => {
    const owner = window();
    if (
      recovering() ||
      !owner ||
      owner.isDestroyed() ||
      event.sender !== owner.webContents ||
      event.senderFrame !== owner.webContents.mainFrame ||
      event.senderFrame?.url.split('#')[0] !== rendererUrl.split('#')[0]
    )
      throw new Error('Native commands are only available to the Haus app.');
  };
  const teardownChannels = new Set<string>([
    NATIVE_CHANNELS.unsubscribe,
    NATIVE_CHANNELS.serverTerminalClose,
  ]);
  const handle = (channel: string, callback: (...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      try {
        assertSender(event);
        return await callback(...args);
      } catch (error) {
        const owner = window();
        const expectedTeardown =
          teardownChannels.has(channel) && (recovering() || !owner || owner.isDestroyed());
        if (!expectedTeardown) logIpcError(channel, error);
        return packIpcError(error);
      }
    });
  };
  installDesktopPlatform(window, assertSender, handle);
  const systemAudioBridge = installDesktopSystemAudioBridge({
    window,
    openWindow,
    iconPath,
    handle,
    hubTarget: () => {
      if (!connection.isHub || !connection.serverUrl) return null;
      const token = connection.getBearerToken();
      return token ? { url: connection.serverUrl, token } : null;
    },
  });
  app.once('before-quit', () => systemAudioBridge.dispose());
  const publishTerminalEvent = (payload: ServerTerminalEvent) => {
    const owner = window();
    if (owner && !owner.isDestroyed() && !owner.webContents.isDestroyed())
      owner.webContents.send(NATIVE_CHANNELS.serverTerminalEvent, payload);
  };
  const terminals = new ServerTerminals(
    new ServerSshStore(app.getPath('userData')),
    publishTerminalEvent,
  );
  const hubTerminals = new HausTerminalClient(
    () => {
      if (!connection.isHub || !connection.serverUrl) return null;
      const token = connection.getBearerToken();
      return token ? { url: connection.serverUrl, token } : null;
    },
    new HubKeyStore(app.getPath('userData')),
    publishTerminalEvent,
  );
  const closeAllTerminals = () => {
    terminals.closeAll();
    hubTerminals.closeAll();
  };
  handle(NATIVE_CHANNELS.serverSshProfile, (id) => terminals.profile(id));
  handle(NATIVE_CHANNELS.serverSshServers, () => terminals.servers());
  handle(NATIVE_CHANNELS.serverSshReconcile, (hubs) => terminals.reconcileHubs(hubs));
  handle(NATIVE_CHANNELS.serverSshRemove, (id) => terminals.remove(id));
  handle(NATIVE_CHANNELS.serverTerminalOpen, (request) => {
    const req = request as ServerTerminalOpen | undefined;
    if (req && typeof req === 'object' && req.mode === 'hub') {
      terminals.close(req.sessionId);
      return hubTerminals.open(req);
    }
    if (req && typeof req === 'object' && 'sessionId' in req) hubTerminals.close(req.sessionId);
    return terminals.open(request as ServerSshTerminalOpen);
  });
  handle(NATIVE_CHANNELS.serverTerminalWrite, (id, data) =>
    hubTerminals.has(id) ? hubTerminals.write(id, data) : terminals.write(id, data),
  );
  ipcMain.on(NATIVE_CHANNELS.serverTerminalInput, (event, id: unknown, data: unknown) => {
    try {
      assertSender(event);
      if (hubTerminals.has(id)) hubTerminals.writeFast(id, data);
      else terminals.writeFast(id, data);
    } catch {
      /* Ignore stale renderers. */
    }
  });
  handle(NATIVE_CHANNELS.serverTerminalResize, (id, cols, rows) =>
    hubTerminals.has(id) ? hubTerminals.resize(id, cols, rows) : terminals.resize(id, cols, rows),
  );
  handle(NATIVE_CHANNELS.serverTerminalClose, (id) => {
    hubTerminals.close(id);
    terminals.close(id);
  });
  ipcMain.on(NATIVE_CHANNELS.serverTerminalAck, (event, id: unknown, bytes: unknown) => {
    try {
      assertSender(event);
      if (hubTerminals.has(id)) hubTerminals.ack(id, bytes);
      else terminals.ack(id, bytes);
    } catch {
      /* Ignore stale renderers. */
    }
  });
  const owner = window();
  owner?.webContents.on('render-process-gone', closeAllTerminals);
  owner?.webContents.on('render-process-gone', cancelDiscovery);
  owner?.webContents.on('render-process-gone', cancelHausNvrDiscovery);
  owner?.webContents.on('destroyed', cancelDiscovery);
  owner?.webContents.on('destroyed', cancelHausNvrDiscovery);
  owner?.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      closeAllTerminals();
      cancelDiscovery();
      cancelHausNvrDiscovery();
    }
  });
  owner?.once('closed', closeAllTerminals);
  app.once('before-quit', closeAllTerminals);
  const cameraDiagnostics = new CameraDiagnostics(join(app.getPath('userData'), 'logs'));
  ipcMain.on(NATIVE_CHANNELS.cameraDiagnostic, (event, value: unknown) => {
    try {
      assertSender(event);
      cameraDiagnostics.write(value);
    } catch {
      // A dismissed renderer cannot append a diagnostic after its window closes.
    }
  });
  const helperDiagnostics = new HelperDiagnostics(join(app.getPath('userData'), 'logs'));
  ipcMain.on(NATIVE_CHANNELS.helperDiagnostic, (event, value: unknown) => {
    try {
      assertSender(event);
      helperDiagnostics.write(value);
    } catch {
      // Ignore late or untrusted renderer diagnostics.
    }
  });
  handle(NATIVE_CHANNELS.startTalk, (id) => helper.startTalk(id));
  handle(NATIVE_CHANNELS.windowChrome, windowChrome);
  handle(NATIVE_CHANNELS.windowAction, (action) => {
    const owner = window();
    if (!owner || owner.isDestroyed()) return;
    if (action === 'close') owner.close();
    else if (action === 'minimize') owner.minimize();
    else if (action === 'maximize') {
      if (owner.isMaximized()) owner.unmaximize();
      else owner.maximize();
    } else throw new Error('Invalid window command.');
  });
  handle(NATIVE_CHANNELS.writeTalk, (data) => helper.writeTalk(data));
  handle(NATIVE_CHANNELS.stopTalk, () => helper.stopTalk());
  handle(NATIVE_CHANNELS.discover, (_event, options) =>
    discoverServers(options as DiscoveryOptions | undefined),
  );
  handle(NATIVE_CHANNELS.discoverHausNvrNodes, () => discoverHausNvrNodes());
  ipcMain.on(NATIVE_CHANNELS.cancelHausNvrDiscovery, (event) => {
    try {
      assertSender(event);
      cancelHausNvrDiscovery();
    } catch {
      // Ignore stale renderer cancellation after navigation or recovery.
    }
  });
  ipcMain.on(NATIVE_CHANNELS.cancelDiscovery, (event) => {
    try {
      assertSender(event);
      cancelDiscovery();
    } catch {
      // Ignore stale renderer cancellation after navigation or recovery.
    }
  });
  handle(NATIVE_CHANNELS.cameraWarm, (request) => cameras.request(request));
  handle(NATIVE_CHANNELS.helper, (request) => {
    const match =
      request &&
      typeof request === 'object' &&
      'path' in request &&
      typeof request.path === 'string'
        ? /^\/api\/cameras\/(camera\.[a-z0-9_]+)\/viewer(?:\/close)?$/.exec(request.path)
        : null;
    return ((match && cameras.viewer(match[1])) || helper).request(request);
  });
  handle(NATIVE_CHANNELS.saveRecoveryKit, async () => {
    const owner = window();
    if (!owner) return false;
    const version = helper.contextVersion();
    const result = await dialog.showSaveDialog(owner, {
      title: 'Save recovery kit',
      defaultPath: join(app.getPath('downloads'), 'haus-recovery.json'),
      filters: [{ name: 'Recovery kit', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return false;
    if (helper.contextVersion() !== version)
      throw new Error('The connected home changed. Choose the export again.');
    const kit = await helper.recoveryKit(),
      temporary = `${result.filePath}.${randomUUID()}.download`;
    try {
      await writeFile(temporary, JSON.stringify(kit, null, 2), { flag: 'wx', mode: 0o600 });
      await rename(temporary, result.filePath);
    } finally {
      await rm(temporary, { force: true });
    }
    return true;
  });
  handle(NATIVE_CHANNELS.saveRecording, async (id) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
      throw new Error('Invalid recording.');
    const owner = window();
    if (!owner) return false;
    const result = await dialog.showSaveDialog(owner, {
      title: 'Save recording',
      defaultPath: join(app.getPath('downloads'), `Haus-${id}.mp4`),
      filters: [{ name: 'Video', extensions: ['mp4'] }],
    });
    if (result.canceled || !result.filePath) return false;
    const response = await helper.media(`haus-media://recordings/${id}/video`, null);
    if (!response.ok || !response.body || response.headers.get('content-type') !== 'video/mp4')
      throw new Error('This recording could not be downloaded.');
    const temporary = `${result.filePath}.${randomUUID()}.download`;
    try {
      await pipeline(
        Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
        createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
      );
      await rename(temporary, result.filePath);
    } finally {
      await rm(temporary, { force: true });
    }
    return true;
  });
  handle(NATIVE_CHANNELS.sidebarMaterial, updateSidebarMaterial);
  handle(NATIVE_CHANNELS.session, () => connection.getSession());
  handle(NATIVE_CHANNELS.cachedHome, async () => {
    const cached = await connection.cachedHome();
    if (cached) helper.resumeCameras();
    return cached;
  });
  handle(NATIVE_CHANNELS.beginPairing, (url) => connection.beginPairing(url));
  handle(NATIVE_CHANNELS.connect, async (url, code, explicitHa) => {
    await cameras.close();
    hubTerminals.closeAll();
    helper.clear();
    return connection.connect(url, code, explicitHa === true);
  });
  handle(NATIVE_CHANNELS.disconnect, async () => {
    await cameras.close();
    hubTerminals.closeAll();
    helper.clear();
    for (const view of addonWindows.values()) if (!view.isDestroyed()) view.close();
    return connection.disconnect();
  });
  handle(NATIVE_CHANNELS.request, (message) => connection.request(validateRequest(message)));
  handle(NATIVE_CHANNELS.nativeProviders, (request) => connection.nativeProviders(request));
  handle(NATIVE_CHANNELS.management, (request) => connection.management(request));
  handle(NATIVE_CHANNELS.integrationLogin, async (flowId, options) => {
    if (
      typeof flowId !== 'string' ||
      flowId.includes('..') ||
      !/^[a-zA-Z0-9_.:%-]{1,128}$/.test(flowId)
    )
      throw new Error('Invalid integration flow.');
    const step = await connection.management({
      method: 'GET',
      path: `config/config_entries/${options === true ? 'options/' : ''}flow/${flowId}`,
    });
    if (
      !step ||
      typeof step !== 'object' ||
      !('type' in step) ||
      step.type !== 'external' ||
      !('url' in step) ||
      typeof step.url !== 'string'
    )
      throw new Error('This flow is not waiting for browser sign-in.');
    const url = new URL(step.url);
    const serverOrigin = connection.serverUrl ? new URL(connection.serverUrl).origin : undefined;
    const isSameOriginLocalHttp =
      url.protocol === 'http:' && serverOrigin !== undefined && url.origin === serverOrigin;
    if ((url.protocol !== 'https:' && !isSameOriginLocalHttp) || url.username || url.password)
      throw new Error('The provider returned an unsupported sign-in URL.');
    await shell.openExternal(url.href);
  });
  handle(NATIVE_CHANNELS.brandIcon, (kind, id, dark, hint) =>
    connection.brandIcon(kind, id, dark === true, hint),
  );
  handle(NATIVE_CHANNELS.brandIconTile, async (kind, id, style, hint) => {
    if (connection.brandIconTile) {
      return connection.brandIconTile(kind, id, style, hint);
    }
    const raw = await connection.brandIcon(kind, id, false, hint);
    return raw ? { dataUri: raw, rendered: false } : null;
  });
  handle(NATIVE_CHANNELS.addon, async (slug) => {
    if (typeof slug !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(slug))
      throw new Error('Invalid add-on.');
    const existing = addonWindows.get(slug);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return;
    }
    const surface = await connection.addonSurface(slug);
    const origin = new URL(surface.url).origin;
    const isolated = session.fromPartition(`haus-addon-${slug}-${Date.now()}`);
    isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    const setCookie = async (value: string) =>
      isolated.cookies.set({
        url: origin,
        name: 'ingress_session',
        value,
        path: '/api/hassio_ingress/',
        httpOnly: true,
        secure: origin.startsWith('https:'),
        sameSite: 'strict',
      });
    if (surface.cookie) await setCookie(surface.cookie);
    const view = new BrowserWindow({
      title: `${surface.title} — Haus`,
      width: 1200,
      height: 860,
      minWidth: 800,
      minHeight: 600,
      backgroundColor: '#080808',
      parent: window() ?? undefined,
      webPreferences: {
        session: isolated,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
      },
    });
    addonWindows.set(slug, view);
    view.webContents.setWindowOpenHandler(({ url }) => {
      try {
        void shell.openExternal(validateExternalUrl(url, connection.serverUrl)).catch(() => {});
      } catch {
        /* Keep unsupported links in the isolated surface. */
      }
      return { action: 'deny' };
    });
    view.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
    view.webContents.on('will-attach-webview', (event) => event.preventDefault());
    const renew = surface.cookie
      ? setInterval(() => {
          void connection
            .addonSurface(slug)
            .then((next) => (next.cookie ? setCookie(next.cookie) : undefined))
            .catch(() => {});
        }, 240_000)
      : undefined;
    view.on('closed', () => {
      clearInterval(renew);
      addonWindows.delete(slug);
      void isolated.clearStorageData();
    });
    await view.loadURL(surface.url);
  });
  handle(NATIVE_CHANNELS.subscribe, (message) => connection.subscribe(validateRequest(message)));
  handle(NATIVE_CHANNELS.unsubscribe, (subscriptionId) => {
    if (typeof subscriptionId !== 'string' || !/^[a-f0-9-]{36}$/.test(subscriptionId))
      throw new Error('Invalid subscription.');
    return connection.unsubscribe(subscriptionId);
  });
  handle(NATIVE_CHANNELS.cameraLastSnapshot, (entityId) => connection.cameraLastSnapshot(entityId));
  handle(NATIVE_CHANNELS.cameraSnapshot, (entityId) =>
    connection.cameraSnapshot(entityId, () => helper.snapshot(entityId)),
  );
  handle(NATIVE_CHANNELS.sceneConfig, (entityId, sceneId) =>
    connection.getSceneConfig(entityId, sceneId),
  );
  handle(NATIVE_CHANNELS.preferences, () => store.getPreferences());
  handle(NATIVE_CHANNELS.setPreferences, async (patch) => {
    const preferences = validatePreferences(patch);
    await store.setPreferences(preferences);
    if (
      preferences.theme === 'light' ||
      preferences.theme === 'dark' ||
      preferences.theme === 'system'
    )
      setAppearance(preferences.theme);
  });
  handle(NATIVE_CHANNELS.openExternal, (url) =>
    shell.openExternal(validateExternalUrl(url, connection.serverUrl)),
  );
  handle(NATIVE_CHANNELS.contextMenu, (items) => {
    return new Promise((resolve) => {
      const owner = window();
      if (!owner || owner.isDestroyed()) return resolve(null);
      let selectedId: string | null = null;
      const list = Array.isArray(items) ? items : [];
      const buildTemplate = (entries: readonly unknown[]): Electron.MenuItemConstructorOptions[] =>
        entries.map((entry) => {
          const item = entry as Record<string, unknown> | null | undefined;
          if (item?.type === 'separator') return { type: 'separator' };
          if (item?.type === 'submenu')
            return {
              label: String(item?.label ?? ''),
              enabled: item?.enabled !== false,
              submenu: buildTemplate(Array.isArray(item?.items) ? item.items : []),
            };
          return {
            label: String(item?.label ?? ''),
            enabled: item?.enabled !== false,
            click: () => {
              selectedId = String(item?.id ?? '');
            },
          };
        });
      const template = buildTemplate(list);
      const menu = Menu.buildFromTemplate(template);
      menu.once('menu-will-close', () => {
        setTimeout(() => resolve(selectedId), 30);
      });
      menu.popup({ window: owner });
    });
  });
}
