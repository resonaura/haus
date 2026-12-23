/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mergeRoomIcons } from '@haus/core/transport';
import type { HassEntity } from '@haus/ha/types';
import type { KgxScrollHandle } from '@kgx/host';
import {
  buildWorkspaceNavigation,
  type HomeRoute,
  type SidebarContextualNav,
} from '@haus/ui/components';
import { recordUserDismissedLights, useHubAlerts } from '@haus/ui/controls';
import { pct } from '@kgx/ir';
import { Box, KgxUiProvider } from '@kgx/ui';
import type { AddDeviceRequest } from '../management/add-device.js';
import { createAbilities } from './abilities.js';
import { WorkspaceCamera } from './camera.js';
import { resolveModalDevice } from './cards.js';
import { buildWorkspaceSpotlightItems, type ActiveFallbackMenu } from './menus.js';
import { useWorkspaceKeys } from './keys.js';
import { collectDismissedLightIds, homeDashboard } from './model.js';
import {
  routeForWidth,
  showsBack,
  usePlatformBack,
  useRequested,
  useSearch,
  useRouteNavigation,
} from './navigation.js';
import { WorkspaceNotice } from './notice.js';
import { WorkspaceOverlays } from './overlays.js';
import { hasIrDevice, useRemoteDispatch, useRemotesPort } from './remotes.js';
import { WorkspaceShellView } from './shell-view.js';
import {
  NON_DEVICE_ROUTES,
  bindWorkspacePlatformHelpers,
  createWorkspaceRemotesRuntime,
  dispatchWorkspaceShortcut,
  resolveWorkspaceViewMetrics,
  type ClientHomeWorkspaceProps,
  type WorkspaceEditingConfig,
} from './workspace-types.js';

export function ClientHomeWorkspace(props: ClientHomeWorkspaceProps) {
  const {
    snapshot,
    preferences,
    viewportSize,
    contentHost,
    rendererName,
    appVersion,
    initialRoute = 'home',
    onRouteChange,
    systemTheme = 'dark',
    reducedTransparency,
    platform,
    management,
    sessionKind,
    requestRpc,
    serversPort,
    demo,
    disabled = false,
    canFavorite = false,
    registry,
    sessionMeta,
    onControl,
    onFavorite,
    onPreferencesPatch,
    onRefresh,
  } = props;
  const home = useMemo(() => homeDashboard(snapshot, preferences), [snapshot, preferences]);
  const roomIcons = useMemo(
    () => mergeRoomIcons(snapshot.areas, preferences.roomIcons),
    [preferences.roomIcons, snapshot.areas],
  );
  const abilities = useMemo(() => createAbilities(props.capabilities), [props.capabilities]);
  const groups = useMemo(
    () => abilities.navigation(buildWorkspaceNavigation(home, roomIcons, hasIrDevice(snapshot))),
    [abilities, home, roomIcons, snapshot],
  );
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const remotesRuntime = createWorkspaceRemotesRuntime({
    snapshot,
    preferences,
    canFavorite,
    scope: sessionMeta?.url,
    demo,
    requestRpc,
    onControl,
    onPreferencesPatch,
    onLogError: props.onLogError,
    setRemoteError,
  });
  const remotesPort = useRemotesPort(remotesRuntime);
  useRemoteDispatch(remotesRuntime);
  const navigation = useRouteNavigation(initialRoute, onRouteChange);
  const { visit: setRoute, openRoot, back: leaveRoute } = navigation;
  const { width, height } = viewportSize;
  const asked = routeForWidth(navigation.route, width);
  const route = abilities.shows(asked) ? asked : 'home';
  const routeRef = useRef(route);
  routeRef.current = route;
  const [camera, setCamera] = useState<string>();
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [previewScene, setPreviewScene] = useState<HassEntity | null>(null);
  const [editingConfig, setEditingConfig] = useState<WorkspaceEditingConfig | null>(null);
  const [addDevice, setAddDevice] = useState<AddDeviceRequest | null>(null);
  const [integrationsRefreshSignal, setIntegrationsRefreshSignal] = useState(0);
  const [fallbackMenu, setFallbackMenu] = useState<ActiveFallbackMenu | null>(null);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const { search, query, setQuery, openSearch, closeSearch, toggleSearch } = useSearch();
  const [serverSidebar, setServerSidebar] = useState<SidebarContextualNav>();
  const activeServerSidebar = route === 'servers' ? serverSidebar : undefined;
  const mainScrollRef = useRef<KgxScrollHandle | null>(null);
  const userLightOffRef = useRef<Map<string, number>>(new Map());
  const homeRef = useRef(home);
  homeRef.current = home;
  const alerts = useHubAlerts({
    transport: props.alertsTransport,
    states: snapshot.states,
    demo,
  });
  const dark = (preferences.theme === 'system' ? systemTheme : preferences.theme) === 'dark';
  const { compact, inset, columns, category, room, roomArea, heading, showCategoryDock } =
    resolveWorkspaceViewMetrics(
      route,
      home,
      snapshot,
      width,
      activeServerSidebar,
      props.adaptive?.get().textScale,
    );

  const closeSurfaces = useCallback(() => {
    setCamera(undefined);
    setSelectedDeviceId('');
    setFallbackMenu(null);
    closeSearch();
  }, [closeSearch]);
  const arrive = useCallback(
    (next: HomeRoute, move: (route: HomeRoute) => void) => {
      closeSurfaces();
      if (next !== 'servers') setServerSidebar(undefined);
      move(next);
      mainScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    },
    [closeSurfaces],
  );
  const go = useCallback((next: HomeRoute) => arrive(next, setRoute), [arrive, setRoute]);
  const goRoot = useCallback((next: HomeRoute) => arrive(next, openRoot), [arrive, openRoot]);
  useRequested(props, route, go, setSelectedDeviceId);
  const goBack = useCallback(() => {
    if (activeServerSidebar) {
      activeServerSidebar.onBack();
      return true;
    }
    return leaveRoute();
  }, [activeServerSidebar, leaveRoute]);
  // Back closes what is on top before it leaves the page underneath.
  usePlatformBack(platform?.subscribeBack, () => {
    if (storyboardOpen) setStoryboardOpen(false);
    else if (fallbackMenu) setFallbackMenu(null);
    else if (search) closeSearch();
    else if (addDevice) setAddDevice(null);
    else if (editingConfig) setEditingConfig(null);
    else if (previewScene) setPreviewScene(null);
    else if (camera) setCamera(undefined);
    else if (selectedDeviceId) setSelectedDeviceId('');
    else return goBack();
    return true;
  });

  useEffect(() => {
    mainScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [route, activeServerSidebar?.title, activeServerSidebar?.activeId]);

  const handleWorkspaceControl = useCallback<typeof onControl>(
    (target, intent, value) => {
      if (routeRef.current === 'category:lights') {
        const dismissedIds = collectDismissedLightIds(
          homeRef.current.categories.find((item) => item.id === 'lights')?.devices,
          target,
          intent,
          value,
        );
        if (dismissedIds.length) recordUserDismissedLights(userLightOffRef.current, dismissedIds);
      }
      onControl(target, intent, value);
    },
    [onControl],
  );

  const openCamera = useCallback(
    (id: string) => {
      setFallbackMenu(null);
      closeSearch();
      setSelectedDeviceId('');
      setCamera(id);
    },
    [closeSearch],
  );
  const openDeviceByEntity = useCallback(
    (entityOrDeviceId: string) => {
      const target = home.devices.find(
        (item) =>
          item.id === entityOrDeviceId ||
          item.accessory.primaryEntityId === entityOrDeviceId ||
          item.accessory.entityIds.includes(entityOrDeviceId),
      );
      if (!target) return;
      closeSearch();
      setFallbackMenu(null);
      if (NON_DEVICE_ROUTES.has(routeRef.current)) setRoute(`category:${target.category}`);
      setSelectedDeviceId(target.id);
    },
    [home.devices, setRoute],
  );

  const handleShortcut = (
    key: string,
    mod: boolean,
    shift = false,
    alt = false,
    preventDefault?: () => void,
  ) =>
    dispatchWorkspaceShortcut(
      { key, mod, shift, alt, preventDefault },
      {
        storyboardOpen,
        hasFallbackMenu: Boolean(fallbackMenu),
        searchOpen: search,
        hasCamera: Boolean(camera),
        toggleStoryboard: () => setStoryboardOpen((value) => !value),
        closeStoryboard: () => setStoryboardOpen(false),
        toggleSearch,
        closeSearch,
        closeFallbackMenu: () => setFallbackMenu(null),
        closeCamera: () => setCamera(undefined),
        openSettings: () => go('settings'),
      },
    );
  useWorkspaceKeys(props.subscribeKeyDown, handleShortcut);

  const allAccessories = useMemo(() => home.devices.map((item) => item.accessory), [home.devices]);
  const activeDevice = useMemo(
    () => resolveModalDevice(home.devices, selectedDeviceId, preferences),
    [home.devices, selectedDeviceId, preferences],
  );
  const closeDeviceModal = useCallback(() => setSelectedDeviceId(''), []);
  const openAddDevice = useCallback(
    (req?: AddDeviceRequest) => setAddDevice(req ?? { mode: 'picker' }),
    [],
  );
  const closeAddDevice = useCallback(() => setAddDevice(null), []);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onAddDeviceSaved = useCallback(() => {
    setIntegrationsRefreshSignal((n) => n + 1);
    onRefreshRef.current?.();
  }, []);
  const openAppsFromAddDevice = useCallback(() => {
    closeAddDevice();
    go('addons');
  }, [closeAddDevice, go]);

  const { boundOpenExternal, copyText, copyPairingCode } = useMemo(
    () => bindWorkspacePlatformHelpers(platform, sessionMeta?.url),
    [platform, sessionMeta?.url],
  );
  const dismissNoticeFn = alerts.dismissNotice;
  const dismissNotice = useCallback((id: string) => void dismissNoticeFn(id), [dismissNoticeFn]);

  const spotlightItems = useMemo(
    () =>
      search
        ? buildWorkspaceSpotlightItems({
            query,
            home,
            snapshot,
            preferences,
            onGo: go,
            onOpenDevice: openDeviceByEntity,
            onOpenCamera: openCamera,
            onControl,
          })
        : [],
    [search, query, home, snapshot, preferences, go, openDeviceByEntity, openCamera, onControl],
  );

  const closeCamera = useCallback(() => setCamera(undefined), []);

  const noticeNode = (
    <WorkspaceNotice error={remoteError} standing={abilities.notice(route)}>
      {props.notice}
    </WorkspaceNotice>
  );

  const cameraModalNode = camera ? (
    <WorkspaceCamera cameraId={camera} home={home} workspace={props} onClose={closeCamera} />
  ) : undefined;

  return (
    <KgxUiProvider
      host={props.host}
      contentHost={contentHost}
      adaptive={props.adaptive}
      portal={props.portal}
      mode={dark ? 'dark' : 'light'}
      liquidGlass={preferences.liquidGlass}
      reducedTransparency={reducedTransparency}
      viewportWidth={width}
      viewportHeight={height}
      extensions={{ brandIcons: props.brandIcons }}
      haptics={platform?.haptics}
    >
      {props.renderHostBridge?.({ home, heading, route, go, openSearch })}
      <Box
        onKeyDown={(event) =>
          handleShortcut(
            event.key,
            Boolean(event.metaKey || event.ctrlKey),
            Boolean(event.shiftKey),
            Boolean(event.altKey),
            () => event.preventDefault(),
          )
        }
        style={{ layout: { width: pct(100), height: pct(100) } }}
      >
        <WorkspaceShellView
          sidebar={props.sidebar}
          notice={noticeNode}
          route={route}
          dark={dark}
          groups={groups}
          activeServerSidebar={activeServerSidebar}
          width={width}
          compact={compact}
          canGoBack={showsBack({
            route,
            compact,
            canGoBack: navigation.canGoBack,
            nested: Boolean(activeServerSidebar),
            backButton: platform?.backButton,
          })}
          inset={inset}
          columns={columns}
          home={home}
          allAccessories={allAccessories}
          snapshot={snapshot}
          preferences={preferences}
          category={category}
          room={room}
          roomArea={roomArea}
          heading={heading}
          showCategoryDock={showCategoryDock}
          search={search}
          demo={demo}
          disabled={disabled}
          canFavorite={canFavorite}
          registry={registry}
          management={management}
          sessionKind={sessionKind}
          requestRpc={requestRpc}
          serversPort={serversPort}
          remotes={remotesPort}
          statistics={props.statistics}
          sessionMeta={sessionMeta}
          appVersion={appVersion}
          encodeQr={props.encodeQr}
          demoPreviewSrc={props.demoPreviewSrc}
          systemAudio={props.systemAudio}
          alertsNotices={alerts.notices}
          alertsError={alerts.error}
          integrationsRefreshSignal={integrationsRefreshSignal}
          platform={platform}
          animateEntrance={props.animateEntrance}
          mainScrollRef={mainScrollRef}
          userLightOffRef={userLightOffRef}
          fetchCameraSnapshot={props.fetchCameraSnapshot}
          boundOpenExternal={boundOpenExternal}
          copyText={copyText}
          renderAudioWorkspace={props.renderAudioWorkspace}
          renderMediaCategoryBanner={props.renderMediaCategoryBanner}
          renderServers={props.renderServers}
          onGo={go}
          onOpenRoot={goRoot}
          onBack={goBack}
          onToggleSearch={toggleSearch}
          onAddDevice={demo || snapshot.user.is_admin ? openAddDevice : undefined}
          onSelectDevice={setSelectedDeviceId}
          onOpenCamera={openCamera}
          onOpenEntity={openDeviceByEntity}
          onPreviewScene={setPreviewScene}
          onEditConfig={setEditingConfig}
          onFallbackMenu={setFallbackMenu}
          onDismissNotice={dismissNotice}
          onServerSidebarChange={setServerSidebar}
          onControl={handleWorkspaceControl}
          onFavorite={onFavorite}
          onTheme={props.onTheme}
          onGrouping={props.onGrouping}
          onPreferencesPatch={onPreferencesPatch}
          onResetLightGroups={props.onResetLightGroups}
          onToggleDemo={props.onToggleDemo}
          onConnect={props.onConnect}
          onDisconnect={props.onDisconnect}
          onManage={props.onManage}
          onApplySceneEntities={props.onApplySceneEntities}
          onRefresh={onRefresh}
        />
        <WorkspaceOverlays
          rendererName={rendererName}
          search={search}
          query={query}
          onQueryChange={setQuery}
          spotlightItems={spotlightItems}
          onCloseSearch={closeSearch}
          fallbackMenu={fallbackMenu}
          onCloseMenu={() => setFallbackMenu(null)}
          activePairing={alerts.activePairing}
          onCopyPairingCode={copyPairingCode}
          onApprovePairing={(sessionId) => void alerts.approvePairing(sessionId)}
          onDismissPairing={(sessionId) => void alerts.dismissPairing(sessionId)}
          deviceModal={
            activeDevice
              ? {
                  device: activeDevice,
                  snapshot,
                  preferences,
                  allAccessories,
                  demo,
                  disabled,
                  canFavorite,
                  statistics: props.statistics,
                  registry,
                  onClose: closeDeviceModal,
                  onSelectDevice: setSelectedDeviceId,
                  onControl: handleWorkspaceControl,
                  onFavorite,
                  onPreferencesPatch,
                  onManage: props.onManage,
                }
              : undefined
          }
          cameraModal={cameraModalNode}
          scenePreview={
            previewScene
              ? {
                  scene: previewScene,
                  snapshot,
                  canEdit: Boolean(demo || snapshot.user.is_admin),
                  onClose: () => setPreviewScene(null),
                  onEdit: () => {
                    setEditingConfig({ kind: 'scene', entity: previewScene });
                    setPreviewScene(null);
                  },
                  onApply: () => {
                    onControl(previewScene.entity_id, 'run');
                    setPreviewScene(null);
                  },
                }
              : undefined
          }
          configEditor={
            editingConfig
              ? {
                  kind: editingConfig.kind,
                  entity: editingConfig.entity,
                  snapshot,
                  demo,
                  management,
                  onApplySceneEntities: props.onApplySceneEntities,
                  onClose: () => setEditingConfig(null),
                  onSaved: () => onRefresh?.(),
                }
              : undefined
          }
          addDevice={
            addDevice
              ? {
                  snapshot,
                  demo,
                  sessionKind,
                  management,
                  requestRpc,
                  openExternal: boundOpenExternal,
                  onCopyText: copyText,
                  embedded: sessionMeta?.embedded,
                  initialRequest: addDevice,
                  onOpenApps: openAppsFromAddDevice,
                  onClose: closeAddDevice,
                  onSaved: onAddDeviceSaved,
                }
              : undefined
          }
          storyboardOpen={storyboardOpen}
          onCloseStoryboard={() => setStoryboardOpen(false)}
        />
      </Box>
    </KgxUiProvider>
  );
}
