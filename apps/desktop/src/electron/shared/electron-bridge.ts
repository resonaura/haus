/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ClientLiveHomeState, NativeContextMenuOption } from '@haus/client/home';
import type { BrandIconHint, BrandIconKind } from '@haus/core/brands';
import type { HostMediaServiceAction, NativeDriverPcmDiagnostics } from '@haus/core/media';
import type { Preferences } from '@haus/core/preferences';
import type {
  AddClusterHubSubmitInput,
  AddClusterHubSubmitResult,
  AlertsTransport,
  CameraPreviewSnapshot,
  ClientTerminalEvent,
  ClientTerminalOpenRequest,
  ClusterMeshStatusView,
  DiscoveredClusterHubCandidate,
  ManagementRequest,
  ServerKind,
  ServerSummaryRecord,
} from '@haus/core/transport';
import type { Area } from '@haus/ha/types';
import type { MoveResult } from '@haus/ha/ui/registry';
import type { DeviceIntent, DeviceTarget } from '@haus/ha/view/home/actions';
import type { DeviceMove } from '@haus/ha/view/registry';
import type { TouchBarSnapshot } from '@haus/touchbar';
import type {
  BrandIconTileResult,
  BrandIconTileStyleRequest,
  PickedTextFile,
  PickTextFileOptions,
  SystemDriverUiStatus,
} from '@haus/ui/components';
import type { HapticEffect, HapticPreferences, HapticState } from '@haus/ui/controls';
import type { DesktopWindowControlsMode } from '@haus/ui/tokens';
import type { FailureReport, RecoveryInfo } from './recovery.js';

export type ElectronHostState = ClientLiveHomeState;

export interface ElectronWindowChrome {
  readonly platform: NodeJS.Platform;
  readonly controls: DesktopWindowControlsMode;
  readonly trafficLights: boolean;
  readonly fullscreen: boolean;
  readonly maximized: boolean;
  readonly dark: boolean;
  readonly reducedTransparency: boolean;
  readonly material:
    | 'liquid-glass'
    | 'vibrancy'
    | 'acrylic'
    | 'blur-my-shell'
    | 'kwin-blur'
    | 'hyprland-blur'
    | 'none';
}

export type ElectronAlertsManagementRequest = Parameters<
  NonNullable<AlertsTransport['management']>
>[0];

export interface ElectronHelperRequest {
  readonly method: 'GET' | 'POST' | 'PATCH';
  readonly path: string;
  readonly data?: Record<string, unknown>;
}

export type ElectronRegistryRequest =
  | { readonly op: 'saveRoom'; readonly value: string; readonly id?: string }
  | { readonly op: 'deleteRoom'; readonly id: string }
  | { readonly op: 'moveDevices'; readonly plan: DeviceMove[] }
  | {
      readonly op: 'updateDevice';
      readonly id: string;
      readonly patch: { name_by_user?: string | null; area_id?: string | null };
    }
  | {
      readonly op: 'updateEntity';
      readonly id: string;
      readonly patch: { name?: string; area_id?: string | null };
    };

export type ElectronServersRequest =
  | { readonly op: 'loadServers' }
  | { readonly op: 'setServerEnabled'; readonly serverId: string; readonly enabled: boolean }
  | {
      readonly op: 'setStorageLimit';
      readonly serverId: string;
      readonly local: boolean;
      readonly limitBytes: number | null;
    }
  | { readonly op: 'removeServer'; readonly serverId: string; readonly kind: ServerKind }
  | { readonly op: 'loadCluster' }
  | { readonly op: 'transferLeadership'; readonly targetHubId: string }
  | { readonly op: 'rebalanceCluster' }
  | { readonly op: 'reconcileCluster' }
  | { readonly op: 'discoverCandidateHubs' }
  | { readonly op: 'enrollHub'; readonly input: AddClusterHubSubmitInput };

export type ElectronSystemAudioEvent =
  | { readonly type: 'status'; readonly status: SystemDriverUiStatus }
  | { readonly type: 'error'; readonly routeId: string; readonly message: string }
  | {
      readonly type: 'diagnostics';
      readonly routeId: string;
      readonly diagnostics: NativeDriverPcmDiagnostics;
    };

export const ELECTRON_CHANNELS = {
  getState: 'haus:el:state',
  stateChanged: 'haus:el:state-changed',
  start: 'haus:el:start',
  scan: 'haus:el:scan',
  connect: 'haus:el:connect',
  cancelPairing: 'haus:el:cancel-pairing',
  reconnect: 'haus:el:reconnect',
  disconnect: 'haus:el:disconnect',
  controlDevice: 'haus:el:control-device',
  setFavorite: 'haus:el:set-favorite',
  setTheme: 'haus:el:set-theme',
  setLightGrouping: 'haus:el:set-light-grouping',
  savePreferences: 'haus:el:save-preferences',
  resetSeparatedLightGroups: 'haus:el:reset-light-groups',
  applySceneEntities: 'haus:el:apply-scene-entities',
  openDeviceAddress: 'haus:el:open-device-address',
  requestRpc: 'haus:el:request-rpc',
  readStatistics: 'haus:el:read-statistics',
  readCameraSnapshot: 'haus:el:read-camera-snapshot',
  management: 'haus:el:management',
  callService: 'haus:el:call-service',
  alertsManagement: 'haus:el:alerts-management',
  registry: 'haus:el:registry',
  helperRequest: 'haus:el:helper-request',
  cameraWarm: 'haus:el:camera-warm',
  talkStart: 'haus:el:talk-start',
  talkWrite: 'haus:el:talk-write',
  talkStop: 'haus:el:talk-stop',
  servers: 'haus:el:servers',
  terminalOpen: 'haus:el:terminal-open',
  terminalWrite: 'haus:el:terminal-write',
  terminalResize: 'haus:el:terminal-resize',
  terminalAck: 'haus:el:terminal-ack',
  terminalClose: 'haus:el:terminal-close',
  terminalEvent: 'haus:el:terminal-event',
  brandIconTile: 'haus:el:brand-tile',
  brandIconSource: 'haus:el:brand-source',
  brandInvalidated: 'haus:el:brand-invalidated',
  mediaMeters: 'haus:el:media-meters',
  systemAudioStatus: 'haus:el:sysaudio-status',
  systemAudioInstall: 'haus:el:sysaudio-install',
  systemAudioUninstall: 'haus:el:sysaudio-uninstall',
  systemAudioSelectDefault: 'haus:el:sysaudio-select-default',
  systemAudioRestoreDefault: 'haus:el:sysaudio-restore-default',
  systemAudioStartRoute: 'haus:el:sysaudio-start-route',
  systemAudioStopRoute: 'haus:el:sysaudio-stop-route',
  systemAudioEvent: 'haus:el:sysaudio-event',
  windowChrome: 'haus:el:window-chrome',
  windowChromeChanged: 'haus:el:window-chrome-changed',
  windowAction: 'haus:el:window-action',
  openExternal: 'haus:el:open-external',
  showContextMenu: 'haus:el:context-menu',
  pickTextFile: 'haus:el:pick-text-file',
  clipboardRead: 'haus:el:clipboard-read',
  clipboardWrite: 'haus:el:clipboard-write',
  hapticsGet: 'haus:el:haptics-get',
  hapticsUpdate: 'haus:el:haptics-update',
  hapticsPerform: 'haus:el:haptics-perform',
  hapticsChanged: 'haus:el:haptics-changed',
  touchBarUpdate: 'haus:el:touchbar-update',
  touchBarAction: 'haus:el:touchbar-action',
  reportFailure: 'haus:el:failure',
  getRecovery: 'haus:el:recovery',
  recoveryAction: 'haus:el:recovery-action',
} as const;

export interface HausElectronBridge {
  readonly platform: NodeJS.Platform;
  getState(): Promise<ElectronHostState>;
  onState(listener: (state: ElectronHostState) => void): () => void;
  start(): Promise<void>;
  scan(explicitHa?: boolean): Promise<void>;
  connect(address: string, code?: string, explicitHa?: boolean): Promise<void>;
  cancelPairing(): Promise<void>;
  reconnect(): Promise<void>;
  disconnect(): Promise<void>;
  controlDevice(target: DeviceTarget, intent: DeviceIntent, value?: unknown): Promise<void>;
  setFavorite(id: string, favorite: boolean): Promise<void>;
  setTheme(theme: Preferences['theme']): Promise<void>;
  setLightGrouping(enabled: boolean): Promise<void>;
  savePreferences(patch: Partial<Preferences>): Promise<void>;
  resetSeparatedLightGroups(): Promise<void>;
  applySceneEntities(entities: Record<string, unknown>): Promise<void>;
  openDeviceAddress(url: string): Promise<void>;
  requestRpc<T = unknown>(message: Record<string, unknown>): Promise<T>;
  readStatistics(message: Record<string, unknown>): Promise<unknown>;
  readCameraSnapshot(id: string, cachedOnly?: boolean): Promise<CameraPreviewSnapshot | null>;
  management<T = unknown>(input: ManagementRequest): Promise<T>;
  callService(action: HostMediaServiceAction): Promise<unknown>;
  alertsManagement(input: ElectronAlertsManagementRequest): Promise<unknown>;
  registry(request: ElectronRegistryRequest): Promise<Area | MoveResult[] | void>;
  helperRequest(hub: string, input: ElectronHelperRequest): Promise<unknown>;
  cameraWarm(
    hub: string,
    cameraId: string,
    action: 'hold' | 'prewarm' | 'release',
    leaseId: string,
  ): Promise<void>;
  talkStart(hub: string, cameraId: string): Promise<void>;
  talkWrite(bytes: Uint8Array): Promise<void>;
  talkStop(): Promise<void>;
  servers(
    request: ElectronServersRequest,
  ): Promise<
    | ServerSummaryRecord[]
    | ClusterMeshStatusView
    | DiscoveredClusterHubCandidate[]
    | AddClusterHubSubmitResult
    | undefined
    | void
  >;
  terminalOpen(request: ClientTerminalOpenRequest): Promise<void>;
  terminalWrite(sessionId: string, data: string): Promise<void>;
  terminalResize(sessionId: string, cols: number, rows: number): void;
  terminalAck(sessionId: string, bytes: number): void;
  terminalClose(sessionId: string): void;
  onTerminalEvent(listener: (event: ClientTerminalEvent) => void): () => void;
  brandIconTile(
    kind: BrandIconKind,
    id: string,
    style: BrandIconTileStyleRequest,
    hint?: BrandIconHint,
  ): Promise<BrandIconTileResult | null>;
  brandIconSource(
    kind: BrandIconKind,
    id: string,
    dark: boolean,
    hint?: BrandIconHint,
  ): Promise<string | null>;
  onBrandInvalidated(listener: (revision?: string) => void): () => void;
  onMediaMeters(
    listener: (stateChanges: Record<string, Record<string, unknown>>) => void,
  ): () => void;
  systemAudioStatus(): Promise<SystemDriverUiStatus>;
  systemAudioInstall(confirmed: boolean): Promise<SystemDriverUiStatus>;
  systemAudioUninstall(confirmed: boolean): Promise<SystemDriverUiStatus>;
  systemAudioSelectDefault(): Promise<SystemDriverUiStatus>;
  systemAudioRestoreDefault(): Promise<boolean>;
  systemAudioStartRoute(routeId: string): Promise<void>;
  systemAudioStopRoute(routeId: string): Promise<void>;
  onSystemAudioEvent(listener: (event: ElectronSystemAudioEvent) => void): () => void;
  getWindowChrome(): Promise<ElectronWindowChrome>;
  onWindowChrome(listener: (chrome: ElectronWindowChrome) => void): () => void;
  windowAction(action: 'close' | 'minimize' | 'maximize' | 'fullscreen'): Promise<void>;
  openExternal(url: string): Promise<void>;
  showContextMenu(items: readonly NativeContextMenuOption[]): Promise<string | null>;
  pickTextFile(options: PickTextFileOptions): Promise<PickedTextFile | null>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
  hapticsGet(): Promise<HapticState>;
  hapticsUpdate(patch: Partial<HapticPreferences>): Promise<HapticState>;
  hapticsPerform(kind: HapticEffect): void;
  onHapticsChanged(listener: (state: HapticState) => void): () => void;
  touchBarUpdate(snapshot: TouchBarSnapshot): void;
  onTouchBarAction(listener: (event: { id: string; revision: number }) => void): () => void;
  reportFailure(report: FailureReport): Promise<void>;
  getRecovery(): Promise<RecoveryInfo>;
  recoveryAction(action: 'reload' | 'restart' | 'copy' | 'close'): Promise<void>;
}

declare global {
  interface Window {
    hausElectron?: HausElectronBridge;
  }
}
