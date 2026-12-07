/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { ELECTRON_CHANNELS as C, type HausElectronBridge } from '../shared/electron-bridge.js';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: HausElectronBridge = {
  platform: process.platform,
  getState: () => ipcRenderer.invoke(C.getState),
  onState: (listener) => subscribe(C.stateChanged, listener),
  start: () => ipcRenderer.invoke(C.start),
  scan: (explicitHa) => ipcRenderer.invoke(C.scan, explicitHa),
  connect: (address, code, explicitHa) => ipcRenderer.invoke(C.connect, address, code, explicitHa),
  cancelPairing: () => ipcRenderer.invoke(C.cancelPairing),
  reconnect: () => ipcRenderer.invoke(C.reconnect),
  disconnect: () => ipcRenderer.invoke(C.disconnect),
  controlDevice: (target, intent, value) =>
    ipcRenderer.invoke(C.controlDevice, target, intent, value),
  setFavorite: (id, favorite) => ipcRenderer.invoke(C.setFavorite, id, favorite),
  setTheme: (theme) => ipcRenderer.invoke(C.setTheme, theme),
  setLightGrouping: (enabled) => ipcRenderer.invoke(C.setLightGrouping, enabled),
  savePreferences: (patch) => ipcRenderer.invoke(C.savePreferences, patch),
  resetSeparatedLightGroups: () => ipcRenderer.invoke(C.resetSeparatedLightGroups),
  applySceneEntities: (entities) => ipcRenderer.invoke(C.applySceneEntities, entities),
  openDeviceAddress: (url) => ipcRenderer.invoke(C.openDeviceAddress, url),
  requestRpc: (message) => ipcRenderer.invoke(C.requestRpc, message),
  readStatistics: (message) => ipcRenderer.invoke(C.readStatistics, message),
  readCameraSnapshot: (id, cachedOnly) => ipcRenderer.invoke(C.readCameraSnapshot, id, cachedOnly),
  management: (input) => ipcRenderer.invoke(C.management, input),
  callService: (action) => ipcRenderer.invoke(C.callService, action),
  alertsManagement: (input) => ipcRenderer.invoke(C.alertsManagement, input),
  registry: (request) => ipcRenderer.invoke(C.registry, request),
  helperRequest: (hub, input) => ipcRenderer.invoke(C.helperRequest, hub, input),
  cameraWarm: (hub, cameraId, action, leaseId) =>
    ipcRenderer.invoke(C.cameraWarm, hub, cameraId, action, leaseId),
  talkStart: (hub, cameraId) => ipcRenderer.invoke(C.talkStart, hub, cameraId),
  talkWrite: (bytes) => ipcRenderer.invoke(C.talkWrite, bytes),
  talkStop: () => ipcRenderer.invoke(C.talkStop),
  servers: (request) => ipcRenderer.invoke(C.servers, request),
  terminalOpen: (request) => ipcRenderer.invoke(C.terminalOpen, request),
  terminalWrite: (sessionId, data) => ipcRenderer.invoke(C.terminalWrite, sessionId, data),
  terminalResize: (sessionId, cols, rows) =>
    ipcRenderer.send(C.terminalResize, sessionId, cols, rows),
  terminalAck: (sessionId, bytes) => ipcRenderer.send(C.terminalAck, sessionId, bytes),
  terminalClose: (sessionId) => ipcRenderer.send(C.terminalClose, sessionId),
  onTerminalEvent: (listener) => subscribe(C.terminalEvent, listener),
  brandIconTile: (kind, id, style, hint) =>
    ipcRenderer.invoke(C.brandIconTile, kind, id, style, hint),
  brandIconSource: (kind, id, dark, hint) =>
    ipcRenderer.invoke(C.brandIconSource, kind, id, dark, hint),
  onBrandInvalidated: (listener) => subscribe(C.brandInvalidated, listener),
  onMediaMeters: (listener) => subscribe(C.mediaMeters, listener),
  systemAudioStatus: () => ipcRenderer.invoke(C.systemAudioStatus),
  systemAudioInstall: (confirmed) => ipcRenderer.invoke(C.systemAudioInstall, confirmed),
  systemAudioUninstall: (confirmed) => ipcRenderer.invoke(C.systemAudioUninstall, confirmed),
  systemAudioSelectDefault: () => ipcRenderer.invoke(C.systemAudioSelectDefault),
  systemAudioRestoreDefault: () => ipcRenderer.invoke(C.systemAudioRestoreDefault),
  systemAudioStartRoute: (routeId) => ipcRenderer.invoke(C.systemAudioStartRoute, routeId),
  systemAudioStopRoute: (routeId) => ipcRenderer.invoke(C.systemAudioStopRoute, routeId),
  onSystemAudioEvent: (listener) => subscribe(C.systemAudioEvent, listener),
  getWindowChrome: () => ipcRenderer.invoke(C.windowChrome),
  onWindowChrome: (listener) => subscribe(C.windowChromeChanged, listener),
  windowAction: (action) => ipcRenderer.invoke(C.windowAction, action),
  openExternal: (url) => ipcRenderer.invoke(C.openExternal, url),
  showContextMenu: (items) => ipcRenderer.invoke(C.showContextMenu, items),
  pickTextFile: (options) => ipcRenderer.invoke(C.pickTextFile, options),
  clipboardRead: () => ipcRenderer.invoke(C.clipboardRead),
  clipboardWrite: (text) => ipcRenderer.invoke(C.clipboardWrite, text),
  hapticsGet: () => ipcRenderer.invoke(C.hapticsGet),
  hapticsUpdate: (patch) => ipcRenderer.invoke(C.hapticsUpdate, patch),
  hapticsPerform: (kind) => ipcRenderer.send(C.hapticsPerform, kind),
  onHapticsChanged: (listener) => subscribe(C.hapticsChanged, listener),
  touchBarUpdate: (snapshot) => ipcRenderer.send(C.touchBarUpdate, snapshot),
  onTouchBarAction: (listener) => subscribe(C.touchBarAction, listener),
  reportFailure: (report) => ipcRenderer.invoke(C.reportFailure, report),
  getRecovery: () => ipcRenderer.invoke(C.getRecovery),
  recoveryAction: (action) => ipcRenderer.invoke(C.recoveryAction, action),
};

contextBridge.exposeInMainWorld('hausElectron', api);
