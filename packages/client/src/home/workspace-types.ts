/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode, RefObject } from 'react';
import type { CapabilityManifest } from '@haus/core/capabilities';
import type { Preferences } from '@haus/core/preferences';
import type { RemoteLayout, RemotesPort } from '@haus/core/remote';
import type {
  AlertsTransport,
  CameraPreviewSnapshot,
  EditableKind,
  HomeNotice,
  ManagementPort,
  RpcRequest,
} from '@haus/core/transport';
import type { Area, HassEntity, HausAction, Snapshot } from '@haus/ha/types';
import type { RegistryController } from '@haus/ha/ui/registry';
import type { HausAccessory } from '@haus/ha/view/types';
import type { KgxScrollHandle } from '@kgx/host';
import { fitColumns } from '@kgx/ir';
import {
  WORKSPACE_ROUTE_LABELS,
  isStoryboardToggleShortcut,
  type BrandIconPort,
  type HomeKitBridgeQrSvg,
  type HomeRoute,
  type HomeSessionStatusInfo,
  type PickTextFileFn,
  type PortableServersManagementPort,
  type SidebarContextualNav,
  type SidebarGroup,
  type StatisticsRequest,
} from '@haus/ui/components';
import type { HapticPort } from '@kgx/haptics';
import type { PortalPort, UiContentHost, UiHostAdapter } from '@kgx/host';
import type { AdaptiveSource, DesktopWindowControlsMode } from '@kgx/ui';
import type {
  CameraClientApi,
  CameraModalVideoRenderer,
  CameraStreamingContext,
  DemoCameraPreviewResolver,
} from '../camera/ports.js';
import type { AddDeviceRequest } from '../management/add-device.js';
import type { ClientSystemAudioProps } from '../media/workspace.js';
import type { ActiveFallbackMenu, ClientMenuPlatform } from './menus.js';
import type { DeviceControl } from '@haus/ha/view/home/actions';
import type { HomeDashboard } from './model.js';
import { COMPACT_WIDTH_PX } from './navigation.js';
import type { SidebarBackdropPort } from './shell.js';

export interface WorkspaceEditingConfig {
  readonly kind: EditableKind;
  readonly entity?: HassEntity;
}

export interface WorkspaceKeyEvent {
  readonly key?: string;
  readonly modifiers?: {
    readonly cmd?: boolean;
    readonly ctrl?: boolean;
    readonly shift?: boolean;
    readonly alt?: boolean;
  };
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  preventDefault(): void;
}

export interface ClientPlatformPort {
  readonly toggleFullscreen?: () => void;
  readonly isFullscreen?: () => boolean;
  readonly windowControls?: DesktopWindowControlsMode;
  readonly trafficLights?: boolean;
  readonly preferNativeContextMenu?: boolean;
  readonly haptics?: HapticPort;
  readonly openExternal?: (url: string, hub: string) => Promise<void>;
  readonly pickTextFile?: PickTextFileFn;
  readonly clipboard?: {
    readText?(): Promise<string>;
    writeText(text: string): Promise<void>;
  };
  readonly showContextMenu?: ClientMenuPlatform['showContextMenu'];
  /** The system's Back. The listener answers whether the app had something to close or leave. */
  readonly subscribeBack?: (listener: () => boolean) => () => void;
  /** Not everybody there has a Back of the system, so a wide window shows one as well. */
  readonly backButton?: boolean;
}

export interface ClientHostBridgeContext {
  readonly home: HomeDashboard;
  readonly heading: string;
  readonly route: HomeRoute;
  readonly go: (route: HomeRoute) => void;
  readonly openSearch: () => void;
}

export const NON_DEVICE_ROUTES = new Set<HomeRoute>([
  'audio',
  'attention',
  'settings',
  'statistics',
  'cameras',
  'devices',
  'integrations',
  'addons',
  'servers',
  'hidden',
  'remotes',
  'menu',
]);

export interface ClientHomeWorkspaceProps {
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly viewportSize: { readonly width: number; readonly height: number };
  readonly host?: UiHostAdapter;
  readonly contentHost?: UiContentHost;
  /** Where dialogs are drawn when the host needs a window of its own for them. */
  readonly portal?: PortalPort;
  /** Safe areas, keyboard, text scale and input of the device; a browser is read by itself. */
  readonly adaptive?: AdaptiveSource;
  readonly rendererName?: string;
  readonly appVersion?: string;
  readonly initialRoute?: HomeRoute;
  /** A page the platform asks for: a link, a notification, the browser's own Back. */
  readonly requestedRoute?: HomeRoute;
  /** A device to open there, from a link that another device of the home made. */
  readonly requestedDevice?: string;
  readonly onRouteChange?: (route: HomeRoute) => void;
  readonly systemTheme?: 'light' | 'dark';
  readonly reducedTransparency?: boolean;
  readonly platform?: ClientPlatformPort;
  readonly animateEntrance?: boolean;
  readonly alertsTransport?: AlertsTransport;
  readonly management?: ManagementPort;
  readonly sessionKind?: 'haus-hub' | 'home-assistant';
  /** What the hub says it can do. Pages it can never serve are not there. */
  readonly capabilities?: CapabilityManifest;
  readonly requestRpc?: RpcRequest;
  readonly serversPort?: PortableServersManagementPort;
  readonly brandIcons?: BrandIconPort;
  readonly subscribeKeyDown?: (listener: (event: WorkspaceKeyEvent) => void) => () => void;
  readonly sidebar?: SidebarBackdropPort;
  readonly streaming?: CameraStreamingContext;
  readonly cameraApi?: CameraClientApi;
  readonly systemAudio?: ClientSystemAudioProps;
  readonly demoPreviewSrc?: DemoCameraPreviewResolver;
  readonly encodeQr?: (payload: string | undefined) => HomeKitBridgeQrSvg | undefined;
  readonly demo?: boolean;
  readonly disabled?: boolean;
  readonly canFavorite?: boolean;
  readonly registry?: Pick<
    RegistryController,
    'saveRoom' | 'deleteRoom' | 'moveDevices' | 'updateDevice' | 'updateEntity'
  >;
  readonly statistics?: StatisticsRequest;
  readonly fetchCameraSnapshot?: (
    id: string,
    cachedOnly?: boolean,
  ) => Promise<CameraPreviewSnapshot | null>;
  readonly onApplySceneEntities?: (entities: Record<string, unknown>) => Promise<void>;
  readonly sessionMeta?: HomeSessionStatusInfo;
  readonly notice?: ReactNode;
  readonly onLogError?: (scope: string, error: unknown) => void;
  readonly renderHostBridge?: (ctx: ClientHostBridgeContext) => ReactNode;
  readonly renderAudioWorkspace?: (ctx: {
    readonly onGo: (route: HomeRoute) => void;
    readonly onControl: DeviceControl;
  }) => ReactNode;
  readonly renderMediaCategoryBanner?: (ctx: {
    readonly onGo: (route: HomeRoute) => void;
    readonly onControl: DeviceControl;
  }) => ReactNode;
  readonly renderServers?: (ctx: {
    readonly columns: number;
    readonly copyText?: (text: string) => void;
    readonly onGo: (route: HomeRoute) => void;
    readonly onContextualSidebarChange: (nav?: SidebarContextualNav) => void;
  }) => ReactNode;
  readonly renderCameraVideo?: CameraModalVideoRenderer;
  readonly renderCameraModal?: (ctx: {
    readonly cameraId: string;
    readonly allAccessories: HomeDashboard['allAccessories'];
    readonly onClose: () => void;
  }) => ReactNode;
  readonly onControl: DeviceControl;
  readonly onFavorite: (id: string, favorite: boolean) => void;
  readonly onTheme: (theme: Preferences['theme']) => void;
  readonly onGrouping: (enabled: boolean) => void;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onResetLightGroups?: () => void;
  readonly onToggleDemo?: (enabled: boolean) => void;
  readonly onManage?: (url: string) => void;
  readonly onConnect?: () => void;
  readonly onRefresh?: () => void;
  readonly onDisconnect?: () => void;
}

export function createWorkspaceRemotesRuntime(params: {
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly canFavorite: boolean;
  readonly scope?: string;
  readonly demo?: boolean;
  readonly requestRpc?: RpcRequest;
  readonly onControl: DeviceControl;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onLogError?: (scope: string, error: unknown) => void;
  readonly setRemoteError: (message: string | null) => void;
}) {
  return {
    snapshot: params.snapshot,
    preferences: params.preferences,
    canEdit: params.canFavorite && Boolean(params.onPreferencesPatch),
    scope: params.scope,
    call: (action: HausAction) => {
      params.setRemoteError(null);
      if (params.requestRpc) return params.requestRpc({ type: 'call_service', ...action });
      if (params.demo && (action.domain === 'scene' || action.domain === 'automation')) {
        params.onControl(action.target.entity_id, 'run');
        return Promise.resolve();
      }
      return Promise.reject(new Error('Connect your home first.'));
    },
    saveRemotes: (remotes: Record<string, RemoteLayout>) =>
      params.onPreferencesPatch?.({ remotes }),
    onError: (error: unknown) => {
      params.onLogError?.('haus:request', error);
      params.setRemoteError(error instanceof Error ? error.message : 'Remote action failed.');
    },
  };
}

export function bindWorkspacePlatformHelpers(
  platform: ClientPlatformPort | undefined,
  sessionUrl?: string,
) {
  const openExternal = platform?.openExternal;
  const clipboard = platform?.clipboard;
  return {
    boundOpenExternal: openExternal
      ? (url: string) =>
          sessionUrl
            ? openExternal(url, sessionUrl)
            : Promise.reject(new Error('Connect your home first.'))
      : undefined,
    copyText: clipboard
      ? (text: string) => void clipboard.writeText(text).catch(() => undefined)
      : undefined,
    copyPairingCode: clipboard
      ? (code: string) =>
          clipboard.writeText(code).then(
            () => true,
            () => false,
          )
      : undefined,
  };
}

export interface WorkspaceShellViewProps {
  readonly sidebar?: SidebarBackdropPort;
  readonly notice?: ReactNode;
  readonly route: HomeRoute;
  readonly dark: boolean;
  readonly groups: readonly SidebarGroup<HomeRoute>[];
  readonly activeServerSidebar?: SidebarContextualNav;
  readonly width: number;
  /** One page at a time, with navigation at the bottom instead of the side. */
  readonly compact: boolean;
  readonly canGoBack: boolean;
  readonly inset: number;
  readonly columns: number;
  readonly home: HomeDashboard;
  readonly allAccessories: readonly HausAccessory[];
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly category?: HomeDashboard['categories'][number];
  readonly room?: HomeDashboard['navigationRooms'][number];
  readonly roomArea?: Area;
  readonly heading: string;
  readonly showCategoryDock: boolean;
  readonly search: boolean;
  readonly demo?: boolean;
  readonly disabled: boolean;
  readonly canFavorite: boolean;
  readonly registry?: ClientHomeWorkspaceProps['registry'];
  readonly management?: ManagementPort;
  readonly sessionKind?: 'haus-hub' | 'home-assistant';
  readonly requestRpc?: RpcRequest;
  readonly serversPort?: PortableServersManagementPort;
  readonly remotes?: RemotesPort;
  readonly statistics?: StatisticsRequest;
  readonly sessionMeta?: ClientHomeWorkspaceProps['sessionMeta'];
  readonly appVersion?: string;
  readonly encodeQr?: (payload: string | undefined) => HomeKitBridgeQrSvg | undefined;
  readonly demoPreviewSrc?: DemoCameraPreviewResolver;
  readonly systemAudio?: ClientSystemAudioProps;
  readonly alertsNotices: readonly HomeNotice[];
  readonly alertsError?: string;
  readonly integrationsRefreshSignal: number;
  readonly platform?: ClientPlatformPort;
  readonly animateEntrance?: boolean;
  readonly mainScrollRef: RefObject<KgxScrollHandle | null>;
  readonly userLightOffRef?: RefObject<Map<string, number>>;
  readonly fetchCameraSnapshot?: (
    id: string,
    cachedOnly?: boolean,
  ) => Promise<CameraPreviewSnapshot | null>;
  readonly boundOpenExternal?: (url: string) => Promise<void>;
  readonly copyText?: (text: string) => void;
  readonly renderAudioWorkspace?: ClientHomeWorkspaceProps['renderAudioWorkspace'];
  readonly renderMediaCategoryBanner?: ClientHomeWorkspaceProps['renderMediaCategoryBanner'];
  readonly renderServers?: ClientHomeWorkspaceProps['renderServers'];
  readonly onGo: (route: HomeRoute) => void;
  readonly onOpenRoot: (route: HomeRoute) => void;
  readonly onBack: () => void;
  readonly onToggleSearch: () => void;
  readonly onAddDevice?: (request?: AddDeviceRequest) => void;
  readonly onSelectDevice: (id: string) => void;
  readonly onOpenCamera: (id: string) => void;
  readonly onOpenEntity: (id: string) => void;
  readonly onPreviewScene: (scene: HassEntity) => void;
  readonly onEditConfig: (cfg: WorkspaceEditingConfig) => void;
  readonly onFallbackMenu: (menu: ActiveFallbackMenu | null) => void;
  readonly onDismissNotice: (id: string) => void;
  readonly onServerSidebarChange: (nav?: SidebarContextualNav) => void;
  readonly onControl: DeviceControl;
  readonly onFavorite: (id: string, favorite: boolean) => void;
  readonly onTheme: ClientHomeWorkspaceProps['onTheme'];
  readonly onGrouping: ClientHomeWorkspaceProps['onGrouping'];
  readonly onPreferencesPatch?: ClientHomeWorkspaceProps['onPreferencesPatch'];
  readonly onResetLightGroups?: ClientHomeWorkspaceProps['onResetLightGroups'];
  readonly onToggleDemo?: ClientHomeWorkspaceProps['onToggleDemo'];
  readonly onConnect?: ClientHomeWorkspaceProps['onConnect'];
  readonly onDisconnect?: ClientHomeWorkspaceProps['onDisconnect'];
  readonly onManage?: ClientHomeWorkspaceProps['onManage'];
  readonly onApplySceneEntities?: ClientHomeWorkspaceProps['onApplySceneEntities'];
  readonly onRefresh?: ClientHomeWorkspaceProps['onRefresh'];
}

export function dispatchWorkspaceShortcut(
  input: {
    readonly key: string;
    readonly mod: boolean;
    readonly shift?: boolean;
    readonly alt?: boolean;
    readonly preventDefault?: () => void;
  },
  actions: {
    readonly storyboardOpen: boolean;
    readonly hasFallbackMenu: boolean;
    readonly searchOpen: boolean;
    readonly hasCamera: boolean;
    readonly toggleStoryboard: () => void;
    readonly closeStoryboard: () => void;
    readonly toggleSearch: () => void;
    readonly closeSearch: () => void;
    readonly closeFallbackMenu: () => void;
    readonly closeCamera: () => void;
    readonly openSettings: () => void;
  },
): void {
  const lower = input.key.toLocaleLowerCase();
  if (
    isStoryboardToggleShortcut({
      key: input.key,
      metaKey: input.mod,
      shiftKey: Boolean(input.shift),
      altKey: Boolean(input.alt),
    })
  ) {
    input.preventDefault?.();
    actions.toggleStoryboard();
    return;
  }
  if (input.mod && !input.shift && lower === 'k') {
    input.preventDefault?.();
    actions.toggleSearch();
    return;
  }
  if (input.mod && (input.key === ',' || lower === 'comma')) {
    input.preventDefault?.();
    actions.openSettings();
    return;
  }
  if (lower !== 'escape') return;
  if (actions.storyboardOpen) actions.closeStoryboard();
  else if (actions.hasFallbackMenu) actions.closeFallbackMenu();
  else if (actions.searchOpen) actions.closeSearch();
  else if (actions.hasCamera) actions.closeCamera();
}

export function resolveWorkspaceViewMetrics(
  route: HomeRoute,
  home: HomeDashboard,
  snapshot: Snapshot,
  width: number,
  activeServerSidebar: SidebarContextualNav | undefined,
  textScale = 1,
) {
  const compact = width <= COMPACT_WIDTH_PX;
  const inset = width <= 430 ? 16 : compact ? 19 : width <= 1180 ? 25 : 32;
  // Tiles that hold a name and a state; larger type needs wider ones.
  const columns = compact
    ? fitColumns({ available: width - inset * 2, min: 148 * textScale, gap: 11 }).columns
    : width <= 1180
      ? 3
      : 4;
  const category = route.startsWith('category:')
    ? home.categories.find((item) => item.id === route.slice(9))
    : undefined;
  const room = route.startsWith('room:')
    ? home.navigationRooms.find((item) => item.id === route.slice(5))
    : undefined;
  const roomArea = snapshot.areas.find((area) => area.area_id === room?.id);
  const heading = room?.name ?? category?.name ?? WORKSPACE_ROUTE_LABELS[route] ?? 'Home';
  const showCategoryDock =
    (route === 'home' || Boolean(category) || route === 'servers') && !activeServerSidebar;
  return { compact, inset, columns, category, room, roomArea, heading, showCategoryDock };
}
