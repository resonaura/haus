/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ContextMenuItem } from '@haus/ui/web';
import type { BrandIconHint, BrandIconKind } from '@haus/core/brands';
import type { ConnectionSecurity } from '@haus/core/protocol';
import type { HubSecurityMigration, HubSecurityState } from '@haus/core/hub';
import type { IconAppearance, ResolvedIconVariation } from '@haus/icons';

export type { BrandIconHint, BrandIconKind, ContextMenuItem };

export interface BrandIconTileStyle {
  readonly appearance: IconAppearance;
  readonly variation: ResolvedIconVariation;
  readonly tintHex?: string;
  readonly size?: number;
}

export interface BrandIconTileResult {
  readonly dataUri: string | null;
  readonly rendered: boolean;
  readonly layout?: 'fill' | 'inset';
  readonly revision?: string;
}

/** The only native capability surface exposed to the renderer. OAuth credentials stay in main. */
export interface DiscoveredServer {
  id: string;
  name: string;
  url: string;
  host: string;
  port: number;
  version?: string;
  kind?: 'haus-hub' | 'home-assistant';
  targetType?: 'home-network' | 'home' | 'standalone-hub' | 'home-assistant';
  homeId?: string;
  hubId?: string;
  hubCount?: number;
  onboarded?: boolean;
  memberUrls?: readonly string[];
  memberNames?: readonly string[];
}

/** A local, unauthenticated pairing hint. Pairing still requires the node key. */
export interface DiscoveredHausNvr {
  id: string;
  name: string;
  url: string;
  host: string;
  port: number;
}

export interface NativeSession {
  url: string;
  name: string;
  kind?: 'haus-hub' | 'home-assistant';
  security?: ConnectionSecurity;
  securityState?: HubSecurityState;
  securityMigration?: HubSecurityMigration;
}

export type NativeEvent =
  | { type: 'camera-warm'; id: string }
  | {
      type: 'system-audio-default-changed';
      status: {
        readonly platform: string;
        readonly state: string;
        readonly coreAudioPresent: boolean;
        readonly isDefaultOutput: boolean;
        readonly defaultOutputUid?: string;
        readonly lastError?: string;
      };
    }
  | {
      type: 'helper-live';
      origin?: 'nvr';
      scope: string;
      online: boolean;
      haConnected?: boolean;
      revision?: string;
      topic?:
        | 'home'
        | 'cameras'
        | 'events'
        | 'devices'
        | 'scenes'
        | 'apps'
        | 'preferences'
        | 'pairing'
        | 'media'
        | 'media-meters';
      sources?: { id: string; available: boolean; expiresAt: number }[];
      stateChanges?: Record<string, Record<string, unknown>>;
      registryChanged?: boolean;
    }
  | { type: 'window'; state: WindowChrome }
  | { type: 'appearance'; sidebarMaterial: SidebarMaterial }
  | { type: 'brand-icons-invalidated'; version: string }
  | {
      type: 'connection';
      status: 'connecting' | 'connected' | 'disconnected' | 'reconnecting';
      error?: string;
      security?: ConnectionSecurity;
      securityState?: HubSecurityState;
      securityMigration?: HubSecurityMigration;
    }
  | {
      type: 'ha-event';
      event: {
        event_type: string;
        data: Record<string, unknown>;
        context?: { id?: string; parent_id?: string | null; user_id?: string | null };
      };
    };

export type SidebarMaterial =
  | 'liquid-glass'
  | 'vibrancy'
  | 'acrylic'
  | 'blur-my-shell'
  | 'kwin-blur'
  | 'hyprland-blur'
  | 'none';

export type HapticPattern = 'generic' | 'alignment' | 'levelChange';

export interface HausNative {
  getCachedHome<T = unknown>(): Promise<{ capturedAt: number; snapshot: T } | null>;
  serverSshProfile(serverId: string): Promise<import('./terminal').ServerSshProfile | null>;
  serverSshServers(): Promise<import('./terminal').ServerSshServer[]>;
  serverSshReconcile?(
    hubs: import('./terminal').ServerSshHubTarget[],
  ): Promise<import('./terminal').ServerSshServer[]>;
  serverSshRemove(serverId: string): Promise<void>;
  serverTerminalOpen(request: import('./terminal').ServerTerminalOpen): Promise<void>;
  serverTerminalWrite(sessionId: string, data: string): Promise<void>;
  serverTerminalInput?(sessionId: string, data: string): void;
  serverTerminalResize(sessionId: string, cols: number, rows: number): Promise<void>;
  serverTerminalAck(sessionId: string, bytes: number): void;
  serverTerminalClose(sessionId: string): Promise<void>;
  onServerTerminal(callback: (event: import('./terminal').ServerTerminalEvent) => void): () => void;
  logCamera?(event: import('./camera-diagnostics').CameraDiagnostic): void;
  logHelperDiagnostic?(event: import('@haus/core/helper-protocol').HelperDiagnostic): void;
  updateTouchBar(model: import('@haus/touchbar').TouchBarSnapshot): Promise<void>;
  onTouchBarAction(callback: (event: { id: string; revision: number }) => void): () => void;
  getHaptics(checkDevice?: boolean): Promise<import('@haus/ui/controls').HapticState>;
  setHaptics(
    preferences: import('@haus/ui/controls').HapticPreferences,
  ): Promise<import('@haus/ui/controls').HapticState>;
  controlFeedback(kind: import('@haus/ui/controls').HapticEffect): void;
  hapticFeedback(pattern?: HapticPattern): void;
  reportFailure(report: import('./recovery').FailureReport): Promise<void>;
  rendererReady(): Promise<void>;
  getRecovery(): Promise<import('./recovery').RecoveryInfo>;
  recoveryAction(action: 'reload' | 'restart' | 'copy' | 'close'): Promise<void>;
  getWindowChrome(): Promise<WindowChrome>;
  windowAction(action: 'close' | 'minimize' | 'maximize'): Promise<void>;
  startTalk(cameraId: string): Promise<void>;
  writeTalk(data: Uint8Array): Promise<void>;
  stopTalk(): Promise<void>;
  saveRecording(id: string): Promise<boolean>;
  saveRecoveryKit(): Promise<boolean>;
  cameraWarm(
    request: import('./camera').CameraWarmRequest,
  ): Promise<import('@haus/core/transport').CameraWarmStatus | null>;
  helper<T = unknown>(request: {
    method: 'GET' | 'POST' | 'PATCH';
    path: string;
    data?: Record<string, unknown>;
  }): Promise<T>;
  nativeProviders<T = unknown>(request: import('./providers').NativeProviderRequest): Promise<T>;
  updateSidebarMaterial(width: number): Promise<SidebarMaterial>;
  openAddon(slug: string): Promise<void>;
  openIntegrationLogin(flowId: string, options?: boolean): Promise<void>;
  management<T = unknown>(request: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    path: string;
    data?: unknown;
  }): Promise<T>;
  brandIcon(
    kind: BrandIconKind,
    id: string,
    dark?: boolean,
    hint?: BrandIconHint,
  ): Promise<string | null>;
  brandIconTile?(
    kind: BrandIconKind,
    id: string,
    style: BrandIconTileStyle,
    hint?: BrandIconHint,
  ): Promise<BrandIconTileResult | null>;
  discover(options?: {
    explicitHa?: boolean;
    rawHubsOnly?: boolean;
    excludeHomeId?: string;
  }): Promise<DiscoveredServer[]>;
  cancelDiscovery(): void;
  discoverHausNvrNodes(): Promise<DiscoveredHausNvr[]>;
  cancelHausNvrDiscovery(): void;
  getSession(): Promise<NativeSession | null>;
  beginPairing(url: string): Promise<boolean>;
  connect(url: string, pairingCode?: string, explicitHa?: boolean): Promise<NativeSession>;
  disconnect(): Promise<void>;
  request<T = unknown>(message: Record<string, unknown>): Promise<T>;
  subscribe<T = unknown>(
    message: Record<string, unknown>,
    callback: (event: T) => void,
  ): Promise<() => void>;
  cameraSnapshot(entityId: string): Promise<CameraSnapshotFrame>;
  cameraLastSnapshot(
    entityId: string,
  ): Promise<{ image: string; receivedAt: number; capturedAt?: number } | null>;
  getSceneConfig(entityId: string, sceneId: string): Promise<Record<string, unknown> | null>;
  onEvent(callback: (event: NativeEvent) => void): () => void;
  getPreferences(): Promise<Record<string, unknown>>;
  setPreferences(patch: Record<string, unknown>): Promise<void>;
  openExternal(url: string): Promise<void>;
  showContextMenu(items: ContextMenuItem[]): Promise<string | null>;
  systemAudioStatus?(): Promise<import('@haus/media/system-audio').SystemDriverStatusSnapshot>;
  systemAudioInstall?(
    confirmed: boolean,
  ): Promise<import('@haus/media/system-audio').SystemDriverStatusSnapshot>;
  systemAudioUninstall?(
    confirmed: boolean,
  ): Promise<import('@haus/media/system-audio').SystemDriverStatusSnapshot>;
  systemAudioSelectDefault?(): Promise<
    import('@haus/media/system-audio').SystemDriverStatusSnapshot
  >;
  systemAudioRestoreDefault?(): Promise<boolean>;
  systemAudioSetActiveRoute?(routeId?: string): Promise<void>;
}

declare global {
  interface Window {
    hausNative?: HausNative;
  }
}

export const NATIVE_CHANNELS = {
  serverSshProfile: 'haus:server-ssh-profile',
  serverSshServers: 'haus:server-ssh-servers',
  serverSshReconcile: 'haus:server-ssh-reconcile',
  serverSshRemove: 'haus:server-ssh-remove',
  serverTerminalOpen: 'haus:server-terminal-open',
  serverTerminalWrite: 'haus:server-terminal-write',
  serverTerminalInput: 'haus:server-terminal-input',
  serverTerminalResize: 'haus:server-terminal-resize',
  serverTerminalAck: 'haus:server-terminal-ack',
  serverTerminalClose: 'haus:server-terminal-close',
  serverTerminalEvent: 'haus:server-terminal-event',
  cameraDiagnostic: 'haus:camera-diagnostic',
  helperDiagnostic: 'haus:helper-diagnostic',
  touchBarUpdate: 'haus:touchbar-update',
  touchBarAction: 'haus:touchbar-action',
  hapticFeedback: 'haus:haptic-feedback',
  hapticSettings: 'haus:haptic-settings',
  hapticConfigure: 'haus:haptic-configure',
  controlFeedback: 'haus:control-feedback',
  reportFailure: 'haus:failure',
  rendererReady: 'haus:renderer-ready',
  recovery: 'haus:recovery',
  recoveryAction: 'haus:recovery-action',
  windowChrome: 'haus:window-chrome',
  windowAction: 'haus:window-action',
  startTalk: 'haus:talk-start',
  writeTalk: 'haus:talk-audio',
  stopTalk: 'haus:talk-stop',
  saveRecording: 'haus:save-recording',
  saveRecoveryKit: 'haus:save-recovery-kit',
  helper: 'haus:helper',
  cameraWarm: 'haus:camera-warm',
  nativeProviders: 'haus:native-providers',
  sidebarMaterial: 'haus:sidebar-material',
  addon: 'haus:addon',
  integrationLogin: 'haus:integration-login',
  management: 'haus:management',
  brandIcon: 'haus:brand-icon',
  brandIconTile: 'haus:brand-icon-tile',
  discover: 'haus:discover',
  cancelDiscovery: 'haus:discover-cancel',
  discoverHausNvrNodes: 'haus:nvr-discover',
  cancelHausNvrDiscovery: 'haus:nvr-discover-cancel',
  session: 'haus:session',
  cachedHome: 'haus:cached-home',
  connect: 'haus:connect',
  beginPairing: 'haus:begin-pairing',
  disconnect: 'haus:disconnect',
  request: 'haus:request',
  event: 'haus:event',
  preferences: 'haus:preferences',
  setPreferences: 'haus:set-preferences',
  openExternal: 'haus:open-external',
  subscribe: 'haus:subscribe',
  unsubscribe: 'haus:unsubscribe',
  cameraSnapshot: 'haus:camera-snapshot',
  cameraLastSnapshot: 'haus:camera-last-snapshot',
  sceneConfig: 'haus:scene-config',
  contextMenu: 'haus:context-menu',
  systemAudioStatus: 'haus:system-audio-status',
  systemAudioInstall: 'haus:system-audio-install',
  systemAudioUninstall: 'haus:system-audio-uninstall',
  systemAudioSelectDefault: 'haus:system-audio-select-default',
  systemAudioRestoreDefault: 'haus:system-audio-restore-default',
  systemAudioSetActiveRoute: 'haus:system-audio-active-route',
} as const;

export interface WindowChrome {
  platform: 'darwin' | 'win32' | 'linux' | 'other';
  controls: 'native-left' | 'native-right' | 'traffic-left' | 'custom-right';
  maximized: boolean;
  fullscreen: boolean;
  focused?: boolean;
  trafficLights?: TrafficLightArtwork;
}

export interface TrafficLightArtwork {
  identity: string;
  width: number;
  height: number;
  gap: number;
  images: Record<
    'light' | 'dark',
    Record<
      'close' | 'minimize' | 'zoom',
      Record<'active' | 'inactive' | 'hover' | 'pressed' | 'disabled', string>
    >
  >;
}

export interface CameraSnapshotFrame {
  image: string;
  receivedAt: number;
  capturedAt?: number;
  fresh: boolean;
}
