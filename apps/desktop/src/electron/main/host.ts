/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import type { NativeContextMenuOption } from '@haus/client/home';
import type { BrandIconHint, BrandIconKind } from '@haus/core/brands';
import type { HostMediaServiceAction } from '@haus/core/media';
import type { Preferences } from '@haus/core/preferences';
import type { ClientTerminalOpenRequest, ManagementRequest } from '@haus/core/transport';
import type { DeviceIntent, DeviceTarget } from '@haus/ha/view/home/actions';
import {
  resolveHostLocalBrandSource,
  resolveHostLocalBrandTile,
} from '@haus/host/runtime/brand-icons';
import { HostHomeRuntime } from '@haus/host/runtime/home-runtime';
import type { HostHomeAppearance, HostHomeBrandIconsContext } from '@haus/host/runtime/state';
import type { TouchBarSnapshot } from '@haus/touchbar';
import type {
  BrandIconTileResult,
  BrandIconTileStyleRequest,
  PickTextFileOptions,
} from '@haus/ui/components';
import type { HapticEffect, HapticPreferences } from '@haus/ui/controls';
import {
  ELECTRON_CHANNELS as C,
  type ElectronAlertsManagementRequest,
  type ElectronHelperRequest,
  type ElectronRegistryRequest,
  type ElectronServersRequest,
} from '../shared/electron-bridge.js';
import { validateFailure, type FailureReport, type RecoveryInfo } from '../shared/recovery.js';
import {
  applyElectronTouchBar,
  ElectronPlatformServices,
  openSafeExternalUrl,
  pickNativeTextFile,
  showNativeContextMenu,
} from './host-platform.js';
import { ElectronMediaBridge } from './media-protocol.js';
import type { SecureStore } from './secure-store.js';
import type { ElectronWindowChromeController } from './window-chrome.js';

interface ElectronBrandBridge {
  resolveTile(
    kind: BrandIconKind,
    id: string,
    style: BrandIconTileStyleRequest,
    hint?: BrandIconHint,
  ): Promise<BrandIconTileResult | null>;
  resolveSource(
    kind: BrandIconKind,
    id: string,
    dark: boolean,
    hint?: BrandIconHint,
  ): Promise<string | null>;
  subscribeInvalidation(listener: (revision?: string) => void): () => void;
}

function createElectronBrandBridge(ctx: HostHomeBrandIconsContext): ElectronBrandBridge {
  return {
    async resolveTile(kind, id, style, hint) {
      if (ctx.isConnected()) {
        if (ctx.sessionKind() === 'haus-hub') {
          const hubTile = await ctx.hubConnection.brandIconTile(kind, id, style, hint);
          if (hubTile?.rendered && hubTile.dataUri) return hubTile;
          if (hubTile?.dataUri) {
            const localTile = await resolveHostLocalBrandTile(kind, id, style, hint, {
              fetchSourceOverride: async () => ({
                dataUri: hubTile.dataUri ?? null,
                isFallback: Boolean(hubTile.dataUri?.startsWith('data:image/svg+xml;')),
              }),
            });
            return localTile
              ? {
                  dataUri: localTile.dataUri,
                  rendered: localTile.rendered,
                  layout: localTile.layout,
                  ...(hubTile.revision ? { revision: hubTile.revision } : {}),
                }
              : null;
          }
          const fallbackTile = await resolveHostLocalBrandTile(kind, id, style, hint);
          return fallbackTile
            ? {
                dataUri: fallbackTile.dataUri,
                rendered: fallbackTile.rendered,
                layout: fallbackTile.layout,
              }
            : null;
        }
        if (ctx.haConnection) {
          const haConn = ctx.haConnection;
          return resolveHostLocalBrandTile(kind, id, style, hint, {
            fetchSourceOverride: async () => {
              const raw = await haConn.brandIcon(kind, id, false, hint);
              return { dataUri: raw, isFallback: Boolean(raw?.startsWith('data:image/svg+xml;')) };
            },
          });
        }
      }
      return resolveHostLocalBrandTile(kind, id, style, hint);
    },
    async resolveSource(kind, id, dark, hint) {
      if (ctx.isConnected()) {
        const remote =
          ctx.sessionKind() === 'home-assistant' && ctx.haConnection
            ? await ctx.haConnection.brandIcon(kind, id, dark, hint)
            : await ctx.hubConnection.brandIcon(kind, id, dark, hint);
        if (remote) return remote;
      }
      return resolveHostLocalBrandSource(kind, id, dark, hint);
    },
    subscribeInvalidation: ctx.subscribeInvalidation,
  };
}

/** Main-process composition root bridging `HostHomeRuntime` + OS adapters to a single `BrowserWindow`. */
export class ElectronHostController {
  readonly runtime: HostHomeRuntime<ElectronBrandBridge>;
  readonly media: ElectronMediaBridge;
  private readonly platform: ElectronPlatformServices;
  private readonly unsubs: Array<() => void> = [];
  private readonly handledChannels: string[] = [];
  private readonly listenerDisposers: Array<() => void> = [];
  private window?: BrowserWindow;

  constructor(
    store: SecureStore,
    stateDirectory: string,
    appearance: HostHomeAppearance,
    private readonly chrome: ElectronWindowChromeController,
    private readonly recovery: {
      readonly reportFailure: (report: FailureReport) => void;
      readonly getInfo: () => RecoveryInfo;
      readonly performAction: (action: 'reload' | 'restart' | 'copy' | 'close') => Promise<void>;
    },
  ) {
    this.runtime = new HostHomeRuntime<ElectronBrandBridge>(
      store,
      {
        stateDirectory,
        runtimeLabel: 'Electron',
        openBrowser: async (url) => openSafeExternalUrl(url),
        onMediaMeters: (stateChanges) => {
          if (stateChanges) this.send(C.mediaMeters, stateChanges);
        },
        createBrandIcons: createElectronBrandBridge,
      },
      undefined,
      undefined,
      appearance,
    );
    this.media = new ElectronMediaBridge(
      () => {
        const state = this.runtime.getSnapshot();
        return state.sessionKind === 'haus-hub' && !state.offline ? state.session?.url : undefined;
      },
      (hub) => this.runtime.createCameraViewer(hub),
      () => this.isWindowActive(),
    );
    this.platform = new ElectronPlatformServices(
      stateDirectory,
      () => this.isWindowActive(),
      this.runtime.managementPort,
      (state) => this.send(C.hapticsChanged, state),
      (event) => this.send(C.systemAudioEvent, event),
    );
  }

  async start(window: BrowserWindow): Promise<void> {
    this.window = window;
    this.media.installProtocol();
    this.registerHandlers();
    this.unsubs.push(
      this.runtime.subscribe(() => this.send(C.stateChanged, this.runtime.getSnapshot())),
      this.runtime.systemPorts.terminal.subscribe((event) => this.send(C.terminalEvent, event)),
      this.chrome.subscribe((snap) => this.send(C.windowChromeChanged, snap)),
    );
    if (this.runtime.brandIcons) {
      this.unsubs.push(
        this.runtime.brandIcons.subscribeInvalidation((rev) => this.send(C.brandInvalidated, rev)),
      );
    }
    await this.platform.start();
  }

  async dispose(): Promise<void> {
    for (const stop of this.unsubs.splice(0)) stop();
    for (const stop of this.listenerDisposers.splice(0)) stop();
    for (const channel of this.handledChannels.splice(0)) ipcMain.removeHandler(channel);
    await Promise.allSettled([this.media.close(), this.platform.dispose()]);
    this.runtime.dispose();
    this.window = undefined;
  }

  private isWindowActive(): boolean {
    return Boolean(this.window && !this.window.isDestroyed() && this.window.isFocused());
  }

  private isAuthorized(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
    const win = this.window;
    return Boolean(win && !win.isDestroyed() && event.sender === win.webContents);
  }

  private send(channel: string, payload: unknown): void {
    const win = this.window;
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  }

  private handle<TArgs extends unknown[], TResult>(
    channel: string,
    fn: (...args: TArgs) => TResult | Promise<TResult>,
  ): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (!this.isAuthorized(event)) throw new Error('Unauthorized IPC sender.');
      return fn(...(args as TArgs));
    });
    this.handledChannels.push(channel);
  }

  private on<TArgs extends unknown[]>(channel: string, fn: (...args: TArgs) => void): void {
    const listener = (event: IpcMainEvent, ...args: unknown[]) => {
      if (!this.isAuthorized(event)) return;
      fn(...(args as TArgs));
    };
    ipcMain.on(channel, listener);
    this.listenerDisposers.push(() => ipcMain.removeListener(channel, listener));
  }

  private registerHandlers(): void {
    this.handle(C.getState, () => this.runtime.getSnapshot());
    this.handle(C.start, () => this.runtime.start());
    this.handle(C.scan, (explicitHa?: boolean) => this.runtime.scan(Boolean(explicitHa)));
    this.handle(C.connect, (address: string, code?: string, explicitHa?: boolean) =>
      this.runtime.connect(String(address), code ? String(code) : undefined, Boolean(explicitHa)),
    );
    this.handle(C.cancelPairing, () => this.runtime.cancelPairing());
    this.handle(C.reconnect, () => this.runtime.reconnect());
    this.handle(C.disconnect, () => this.runtime.disconnect());
    this.handle(C.controlDevice, (target: DeviceTarget, intent: DeviceIntent, value?: unknown) =>
      this.runtime.controlDevice(target, intent, value),
    );
    this.handle(C.setFavorite, (id: string, favorite: boolean) =>
      this.runtime.setFavorite(id, Boolean(favorite)),
    );
    this.handle(C.setTheme, (theme: Preferences['theme']) => this.runtime.setTheme(theme));
    this.handle(C.setLightGrouping, (enabled: boolean) =>
      this.runtime.setLightGrouping(Boolean(enabled)),
    );
    this.handle(C.savePreferences, (patch: Partial<Preferences>) =>
      this.runtime.savePreferences(patch),
    );
    this.handle(C.resetSeparatedLightGroups, () => this.runtime.resetSeparatedLightGroups());
    this.handle(C.applySceneEntities, (entities: Record<string, unknown>) =>
      this.runtime.applySceneEntities(entities),
    );
    this.handle(C.openDeviceAddress, (url: string) =>
      this.runtime.openDeviceAddress(url, async (target) => openSafeExternalUrl(target)),
    );
    this.handle(C.requestRpc, (msg: Record<string, unknown>) => this.runtime.requestRpc(msg));
    this.handle(C.readStatistics, (msg: Record<string, unknown>) =>
      this.runtime.readStatistics(msg),
    );
    this.handle(C.readCameraSnapshot, (id: string, cachedOnly?: boolean) =>
      this.runtime.readCameraSnapshot(id, Boolean(cachedOnly)),
    );
    this.handle(C.management, (input: ManagementRequest) =>
      this.runtime.managementPort.management(input),
    );
    this.handle(C.callService, (action: HostMediaServiceAction) =>
      this.runtime.managementPort.callService?.(action),
    );
    this.handle(C.alertsManagement, (input: ElectronAlertsManagementRequest) =>
      this.runtime.alertsTransport.management?.(input),
    );
    this.handle(C.registry, (req: ElectronRegistryRequest): Promise<unknown> =>
      this.handleRegistry(req),
    );
    this.handle(C.helperRequest, async (hub: string, input: ElectronHelperRequest) => {
      const viewer = this.runtime.createCameraViewer(hub);
      try {
        return await viewer.request(input);
      } finally {
        viewer.clear();
      }
    });
    this.handle(
      C.cameraWarm,
      (hub: string, cameraId: string, action: 'hold' | 'prewarm' | 'release', leaseId: string) =>
        this.media.warm(hub, cameraId, action, leaseId),
    );
    this.handle(C.talkStart, (hub: string, cameraId: string) =>
      this.media.startTalk(hub, cameraId),
    );
    this.handle(C.talkWrite, (bytes: Uint8Array) => this.media.writeTalk(new Uint8Array(bytes)));
    this.handle(C.talkStop, () => this.media.stopTalk());
    this.handle(C.servers, (req: ElectronServersRequest): Promise<unknown> =>
      this.handleServers(req),
    );
    this.handle(C.terminalOpen, (req: ClientTerminalOpenRequest) =>
      this.runtime.systemPorts.terminal.open(req),
    );
    this.handle(C.terminalWrite, (sessionId: string, data: string) =>
      this.runtime.systemPorts.terminal.write(sessionId, data),
    );
    this.on(C.terminalResize, (sessionId: string, cols: number, rows: number) =>
      this.runtime.systemPorts.terminal.resize(sessionId, cols, rows),
    );
    this.on(C.terminalAck, (sessionId: string, bytes: number) =>
      this.runtime.systemPorts.terminal.ack(sessionId, bytes),
    );
    this.on(C.terminalClose, (sessionId: string) =>
      this.runtime.systemPorts.terminal.close(sessionId),
    );
    this.handle(
      C.brandIconTile,
      (kind: BrandIconKind, id: string, style: BrandIconTileStyleRequest, hint?: BrandIconHint) =>
        this.runtime.brandIcons
          ? this.runtime.brandIcons.resolveTile(kind, id, style, hint)
          : resolveHostLocalBrandTile(kind, id, style, hint),
    );
    this.handle(
      C.brandIconSource,
      (kind: BrandIconKind, id: string, dark: boolean, hint?: BrandIconHint) =>
        this.runtime.brandIcons
          ? this.runtime.brandIcons.resolveSource(kind, id, dark, hint)
          : resolveHostLocalBrandSource(kind, id, dark, hint),
    );
    this.handle(C.systemAudioStatus, () => this.platform.getSystemAudioStatus());
    this.handle(C.systemAudioInstall, (confirmed: boolean) =>
      this.platform.installSystemAudio(Boolean(confirmed)),
    );
    this.handle(C.systemAudioUninstall, (confirmed: boolean) =>
      this.platform.uninstallSystemAudio(Boolean(confirmed)),
    );
    this.handle(C.systemAudioSelectDefault, () => this.platform.selectSystemAudioDefault());
    this.handle(C.systemAudioRestoreDefault, () => this.platform.restoreSystemAudioDefault());
    this.handle(C.systemAudioStartRoute, (routeId: string) =>
      this.platform.startSystemAudioRoute(routeId),
    );
    this.handle(C.systemAudioStopRoute, (routeId: string) =>
      this.platform.stopSystemAudioRoute(routeId),
    );
    this.handle(C.windowChrome, () => this.chrome.getSnapshot());
    this.handle(C.windowAction, (action: 'close' | 'minimize' | 'maximize' | 'fullscreen') =>
      this.chrome.perform(action),
    );
    this.handle(C.openExternal, (url: string) => openSafeExternalUrl(url));
    this.handle(C.showContextMenu, (items: readonly NativeContextMenuOption[]) =>
      showNativeContextMenu(this.window, items),
    );
    this.handle(C.pickTextFile, (options?: PickTextFileOptions) =>
      pickNativeTextFile(this.window, options),
    );
    this.handle(C.clipboardRead, () => this.platform.readClipboard());
    this.handle(C.clipboardWrite, (text: string) => this.platform.writeClipboard(text));
    this.handle(C.hapticsGet, () => this.platform.getHaptics());
    this.handle(C.hapticsUpdate, (patch: Partial<HapticPreferences>) =>
      this.platform.updateHaptics(patch),
    );
    this.on(C.hapticsPerform, (kind: HapticEffect) => this.platform.performHaptic(kind));
    this.on(C.touchBarUpdate, (snapshot: TouchBarSnapshot) =>
      applyElectronTouchBar(this.window, snapshot, (evt) => this.send(C.touchBarAction, evt)),
    );
    this.handle(C.reportFailure, (raw: unknown) => {
      this.recovery.reportFailure(validateFailure(raw));
    });
    this.handle(C.getRecovery, () => this.recovery.getInfo());
    this.handle(C.recoveryAction, (action: 'reload' | 'restart' | 'copy' | 'close') =>
      this.recovery.performAction(action),
    );
  }

  private async handleRegistry(req: ElectronRegistryRequest): Promise<unknown> {
    switch (req.op) {
      case 'saveRoom':
        return this.runtime.registry.saveRoom(req.value, req.id);
      case 'deleteRoom':
        return this.runtime.registry.deleteRoom(req.id);
      case 'moveDevices':
        return this.runtime.registry.moveDevices(req.plan);
      case 'updateDevice':
        return this.runtime.registry.updateDevice(req.id, req.patch);
      case 'updateEntity':
        return this.runtime.registry.updateEntity(req.id, req.patch);
    }
  }

  private async handleServers(req: ElectronServersRequest): Promise<unknown> {
    const port = this.runtime.systemPorts.servers;
    switch (req.op) {
      case 'loadServers':
        return port.loadServers();
      case 'setServerEnabled':
        return port.setServerEnabled(req.serverId, req.enabled);
      case 'setStorageLimit':
        return port.setStorageLimit?.(req.serverId, req.local, req.limitBytes);
      case 'removeServer':
        return port.removeServer?.(req.serverId, req.kind);
      case 'loadCluster':
        return port.loadCluster?.();
      case 'transferLeadership':
        return port.transferLeadership?.(req.targetHubId);
      case 'rebalanceCluster':
        return port.rebalanceCluster?.();
      case 'reconcileCluster':
        return port.reconcileCluster?.();
      case 'discoverCandidateHubs':
        return port.discoverCandidateHubs?.();
      case 'enrollHub':
        return port.enrollHub?.(req.input);
    }
  }
}
