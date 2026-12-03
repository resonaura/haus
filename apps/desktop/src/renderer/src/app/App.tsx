/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { routeHeading } from './heading';
import { useTouchBar } from '@haus/ui/primitives';
import { homeTouchBarModel } from '@haus/touchbar';

import { createDeviceActions } from '../features/devices/device-actions';
import { useAccessoryContextMenu } from '../features/devices/useAccessoryContextMenu';
import * as features from './deferred-features';
import { MediaCategoryBanner, MediaHost } from '../features/media/MediaHost';
import { RemotesHost } from '../features/remotes/RemotesHost';
import { hasIrDevice } from '../../../shared/remotes';
import { usePairingRequests } from '../features/pairing';
import {
  Deferred,
  EmptyState as Empty,
  HausComponentStoryboard,
  isStoryboardToggleShortcut,
  Section,
} from '@haus/ui/components';
import { AppNotifications } from '../components/ui/AppNotifications';
import { AccessoryGrid } from '../features/devices/AccessoryGrid';
import { DeviceGroups } from '../features/devices/DeviceGroups';
import { ContextMenu } from '@haus/ui/web';
import { homeCategorySummaries } from '@haus/ha/view/categories';
import { useHomeView } from '../features/home/useHomeView';
import { accessoriesForCategory, categories } from '../model/categories';
import { roomTemperatureFor } from '../model/home-view';
import { HomeOverview } from '../features/home/HomeOverview';
import { ServerCollection } from '../features/servers/ServerCollection';
import { Sidebar } from './shell/Sidebar';
import { Topbar } from './shell/Topbar';
import { HomeStartup } from './shell/HomeStartup';
import { type Route } from './navigation';
import { isEntityActive } from '../model/device-appearance';

import { AutomationsPage } from '../features/automations/AutomationsPage';
import { useModalMaterial } from '../hooks/useModalMaterial';
import { lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Box,
  HausButton,
  HausScrollArea,
  Heading,
  Pressable,
  SCROLL_SHADOW_PRESETS,
  Text,
} from '@haus/ui';
import {
  Archive,
  ArrowLeft,
  Eye,
  Heart,
  House,
  LayoutGrid,
  Plus,
  Radio,
  Search,
  Sparkles,
  RefreshCw,
  Settings,
  Server,
  Plug,
} from 'lucide-react';
import { useHaus, message } from '../hooks/useHaus';
import { useNativeSidebar } from '../hooks/useNativeSidebar';
import { useHomeNotifications } from '../hooks/useHomeNotifications';
import type { HausAccessory, HassEntity } from '../model';
import { cameraProviderHint, relatedCameraAccessories } from '@haus/ha/view/device-relationships';
import { buildInventory } from '../model/inventory';
import { CameraPreview } from '../features/cameras/CameraCard';
import { CameraCollection } from '../features/cameras/CameraCollection';

import { SceneCollection } from '../features/scenes/SceneCollection';
import { HomeCategoryDock } from '../features/home/HomeCategoryDock';

import { Spotlight } from '../features/search/Spotlight';
import { RoomIconPicker } from '../features/rooms/RoomIconPicker';
import { RoomCategoryBar } from '../features/rooms/RoomCategoryBar';
import { mergeRoomIcons } from '../features/rooms/room-candidates';

import { homeControls, stableQuickControls } from '../model/home-controls';
import type { ServerDevicePreference } from '../model/preferences';
import type { HomeServer } from '../features/servers/types';
import { serverHasNvr } from '../features/servers/server-connections';
import { ServerIcon } from '../components/icons/ServerIcon';

const RoomServers = lazy(() =>
  import('../features/servers/RoomServers').then((module) => ({ default: module.RoomServers })),
);

const isActive = (accessory: HausAccessory) => isEntityActive(accessory.state);

export function App() {
  const haus = useHaus();
  const { snapshot, model, mode, status, preferences, notify } = haus;
  const visibleDeviceCount = useMemo(
    () => buildInventory(snapshot, model.accessories).length,
    [snapshot, model.accessories],
  );
  const showRemotes = useMemo(() => hasIrDevice(snapshot), [snapshot]);
  const homeNotices = useHomeNotifications(
    snapshot,
    mode === 'live' && status === 'connected',
    haus.session?.url,
  );
  const { activePairing, dismissPairing } = usePairingRequests(
    mode === 'live' && status === 'connected',
    haus.session,
  );
  const [route, setRoute] = useState<Route>({ kind: 'home' });
  const [selectedServerId, setSelectedServerId] = useState<string>();
  const [selectedServer, setSelectedServer] = useState<HomeServer>();
  const [serverTab, setServerTab] = useState('overview');
  const [serverActionsContainer, setServerActionsContainer] = useState<HTMLDivElement | null>(null);
  const [serverStatus, setServerStatus] = useState<'online' | 'offline' | 'paused' | 'unknown'>(
    'unknown',
  );
  const isServers = route.kind === 'servers' || route.kind === 'nvr';
  const isServerDetail = isServers && Boolean(selectedServerId);
  const selectedServerName =
    preferences.serverDevices?.[selectedServerId ?? '']?.name ?? selectedServer?.name ?? 'Server';
  const isHomeOverview = route.kind === 'home' || route.kind === 'category' || isServers;
  const [selected, setSelected] = useState<string | null>(null);
  const [controllerEntityId, setControllerEntityId] = useState<string | null>(null);
  const [camera, setCamera] = useState<HassEntity | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [addDeviceOpen, setAddDeviceOpen] = useState(false);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const roomIcons = useMemo(
    () => mergeRoomIcons(snapshot.areas, preferences.roomIcons),
    [snapshot.areas, preferences.roomIcons],
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [storyboardMode, setStoryboardMode] = useState<'closed' | 'pinned' | 'peek'>('closed');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  useNativeSidebar(sidebarOpen);
  useModalMaterial();
  const [roomCategory, setRoomCategory] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const userLightOffRef = useRef<Map<string, number>>(new Map());
  const accessory = model.accessories.find((a) => a.primaryEntityId === selected);
  const [selectedLightGroup, setSelectedLightGroup] = useState<{
    key: string;
    memberIds: string[];
  } | null>(null);
  const view = useHomeView({ model, snapshot, preferences, route, search: '', selectedLightGroup });
  const {
    hiddenAppIds,
    hiddenHomeIds,
    appHidden,
    homeHidden,
    isFavorite,
    visibleAccessories,
    homeAccessories,
    lightGroup,
    hiddenAccessories,
    navigationCategories,
    cameraOwner,
    appCameras,
    camerasForRoom,
    scenesForRoom,
    sortedHomeScenes,
    hiddenCameraMatches,
    hiddenSceneMatches,
    hiddenCount: hiddenAccessoryCount,
    orderedRooms,
    homeRooms,
    navigationRooms,
    appAttention,
    homeAttention,
    homeCameras,
    homeCamerasForRoom,
    indoorTemperature,
    appScenes,
  } = view;
  const hiddenServerCount = Object.values(preferences.serverDevices ?? {}).filter(
    (preference) => preference.appHidden,
  ).length;
  const hiddenCount = hiddenAccessoryCount + hiddenServerCount;
  const actions = createDeviceActions({
    haus,
    view,
    onSelect: setSelected,
    onControllerEntity: setControllerEntityId,
    onCamera: setCamera,
    onLightGroup: setSelectedLightGroup,
    onConnect: () => setConnectOpen(true),
    onUserLightOff: (ids) => {
      if (route.kind !== 'category' || route.id !== 'lights') return;
      const expiresAt = performance.now() + 5000;
      for (const id of ids) userLightOffRef.current.set(id, expiresAt);
    },
  });
  const {
    run,
    runLightGroup,
    separateLights,
    restoreFromApp,
    toggleAppVisibility,
    toggleHomeVisibility,
    openAccessory,
    quick,
    sceneRun,
    openServer,
    toggleFavorite,
  } = actions;
  const { contextMenu, closeContextMenu, handleContextAction, showAccessoryContextMenu } =
    useAccessoryContextMenu({ haus, view, actions });
  const room = route.kind === 'room' ? model.rooms.find((r) => r.id === route.id) : undefined;
  const setRoomIcon = (areaId: string, icon: string) =>
    haus.savePreferences({
      roomIcons: { ...preferences.roomIcons, [areaId]: icon },
    });
  const saveServerDevice = (id: string, value: ServerDevicePreference) =>
    haus.savePreferences({ serverDevices: { ...preferences.serverDevices, [id]: value } });
  const roomCameras = route.kind === 'room' ? camerasForRoom(route.id) : [];
  const roomAllAccessories =
    route.kind === 'room' ? visibleAccessories.filter((a) => a.areaId === route.id) : [];
  const roomTemperatureLabel = room ? roomTemperatureFor(roomAllAccessories, snapshot) : '—';
  const heading = routeHeading(route, room?.name, categories);
  useTouchBar(homeTouchBarModel(heading, route.kind), (id) => {
    if (id === 'search') setSearchOpen(true);
    else if (id === 'home' || id === 'rooms' || id === 'scenes') go({ kind: id });
  });
  const go = (next: Route) => {
    setAddDeviceOpen(false);
    setServerStatus('unknown');
    setSelectedServerId(undefined);
    setSelectedServer(undefined);
    setServerTab('overview');
    setRoute(next);
    setSearchQuery('');
    setSidebarOpen(false);
    setRoomCategory(null);
    scrollRef.current?.scrollTo({ top: 0 });
  };
  useEffect(() => {
    setRoomCategory(null);
  }, [route]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'u') {
        event.preventDefault();
        setStoryboardMode((prev) => (prev === 'closed' ? 'pinned' : 'closed'));
        return;
      }
      if (event.altKey && (event.code === 'Backquote' || event.key === '`' || event.key === '~')) {
        if (!event.repeat) {
          event.preventDefault();
          setStoryboardMode((prev) => (prev === 'closed' ? 'peek' : prev));
        }
        return;
      }
      if (isStoryboardToggleShortcut(event)) {
        event.preventDefault();
        setStoryboardMode((prev) => (prev === 'closed' ? 'pinned' : 'closed'));
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
        setTimeout(() => document.querySelector<HTMLInputElement>('.spotlight-input')?.focus(), 30);
      }
      if (event.key === 'Escape') {
        setStoryboardMode('closed');
        closeContextMenu();
        setSearchOpen(false);
        setSearchQuery('');
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (
        event.code === 'Backquote' ||
        event.key === '`' ||
        event.key === '~' ||
        event.key === 'Alt'
      ) {
        setStoryboardMode((prev) => (prev === 'peek' ? 'closed' : prev));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [closeContextMenu]);
  const sourceAccessories = route.kind === 'hidden' ? hiddenAccessories : visibleAccessories;
  const filtered =
    route.kind === 'category'
      ? accessoriesForCategory(homeAccessories, route.id, {
          services: snapshot.services,
          excludeCameras: true,
        })
      : sourceAccessories.filter(
          (a) =>
            a.primaryEntityId.split('.')[0] !== 'camera' &&
            (!isHomeOverview || !homeHidden(a)) &&
            (route.kind !== 'room' || a.areaId === route.id),
        );
  const homeCategoryItems = homeCategorySummaries(
    navigationCategories,
    homeAccessories,
    snapshot.services,
    indoorTemperature,
  );
  const categoryRoomCount = new Set(filtered.map((item) => item.areaId || 'unassigned')).size;
  const categoryActiveCount = filtered.filter(isActive).length;
  const favorites = filtered.filter(isFavorite);
  const hasServerFavorites = Object.values(preferences.serverDevices ?? {}).some(
    (preference) => preference.favorite && !preference.appHidden,
  );
  const roomCategories =
    route.kind === 'room'
      ? categories.filter(
          (category) =>
            accessoriesForCategory(roomAllAccessories, category.id, {
              services: snapshot.services,
              excludeCameras: true,
            }).length > 0,
        )
      : [];
  const effectiveRoomCategory = roomCategory ?? 'all';
  const showRoomCategory =
    route.kind === 'room' && effectiveRoomCategory !== 'all' && roomAllAccessories.length > 0;
  const { controls: rankedQuickControls, usingFavorites: hasHomeFavorites } = homeControls(
    homeAccessories,
    preferences.favorites,
    preferences.manualUsage,
  );
  const quickSelectionKey = `${route.kind}:${mode}:${haus.session?.url ?? ''}:${preferences.favorites.join(',')}`;
  const [quickSelection, setQuickSelection] = useState<{ key: string; ids: string[] }>({
    key: '',
    ids: [],
  });
  const homeQuickControls = stableQuickControls(
    quickSelection.key === quickSelectionKey ? quickSelection.ids : [],
    rankedQuickControls,
    homeAccessories,
  );
  const quickSelectionIds = homeQuickControls.map((item) => item.id).join(',');
  useEffect(() => {
    setQuickSelection({
      key: quickSelectionKey,
      ids: quickSelectionIds ? quickSelectionIds.split(',') : [],
    });
  }, [quickSelectionKey, quickSelectionIds]);
  const renderGrid = (
    items: HausAccessory[],
    hiddenView = false,
    className = 'accessory-grid',
    scopeKey = `scope:${route.kind}`,
    children?: ReactNode,
  ) => (
    <AccessoryGrid
      key={scopeKey}
      items={items}
      hiddenView={hiddenView}
      className={className}
      scopeKey={scopeKey}
      isHomeOverview={isHomeOverview}
      search=""
      preferences={preferences}
      rooms={model.rooms}
      appHidden={appHidden}
      homeHidden={homeHidden}
      isFavorite={isFavorite}
      savePreferences={haus.savePreferences}
      onContextMenu={showAccessoryContextMenu}
      onRestore={restoreFromApp}
      onOpen={openAccessory}
      onQuick={quick}
      children={children}
    />
  );
  const renderGroupedGrid = (
    items: HausAccessory[],
    grouping: 'category' | 'room',
    hiddenView = false,
  ) => (
    <DeviceGroups
      key={`${haus.session?.url ?? mode}:${route.kind}:${'id' in route ? route.id : ''}:${grouping}`}
      items={items}
      grouping={grouping}
      hiddenView={hiddenView}
      preferences={preferences}
      search=""
      orderedRooms={orderedRooms}
      model={model}
      scrollRef={scrollRef}
      route={route}
      go={go}
      userLightOffRef={userLightOffRef}
      renderGrid={renderGrid}
    />
  );
  const sceneControls = {
    demo: mode === 'demo',
    onSaved: () => void haus.refresh(),
    hiddenHomeIds,
    onToggleHome: (scene: HassEntity) => toggleHomeVisibility(scene.entity_id),
    onToggleApp: (scene: HassEntity) => toggleAppVisibility(scene.entity_id),
  };
  const renderScenes = (
    scenes: HassEntity[] = appScenes,
    horizontal = true,
    hiddenView = false,
  ) => (
    <SceneCollection
      scenes={scenes}
      snapshot={snapshot}
      model={model}
      onRun={sceneRun}
      openServer={openServer}
      horizontal={horizontal}
      showAccessoryCount={route.kind !== 'home'}
      hiddenView={hiddenView}
      {...sceneControls}
    />
  );
  const renderCameras = (cameras: HassEntity[] = appCameras, horizontal = false) => (
    <CameraCollection
      cameras={cameras}
      allCameraIds={model.cameras.map((item) => item.entity_id)}
      demo={mode === 'demo'}
      paused={Boolean(camera)}
      horizontal={horizontal}
      homeOverview={route.kind === 'home'}
      preferences={preferences}
      savePreferences={haus.savePreferences}
      roomName={(item) => model.rooms.find((room) => room.id === cameraOwner(item)?.areaId)?.name}
      homeHidden={(item) => {
        const owner = cameraOwner(item);
        return owner ? homeHidden(owner) : hiddenHomeIds.has(item.entity_id);
      }}
      appHidden={(item) => {
        const owner = cameraOwner(item);
        return owner ? appHidden(owner) : hiddenAppIds.has(item.entity_id);
      }}
      onOpen={setCamera}
      onToggleHome={(item) => toggleHomeVisibility(item.entity_id)}
      onToggleApp={(item) => toggleAppVisibility(item.entity_id)}
      onError={(error) => notify(message(error))}
    />
  );
  return (
    <Box className={`app-shell ${sidebarOpen ? 'sidebar-is-open' : ''}`}>
      <Sidebar
        route={route}
        go={go}
        categories={navigationCategories}
        rooms={navigationRooms}
        roomIcons={roomIcons}
        onCreateRoom={snapshot.user.is_admin ? () => setCreatingRoom(true) : undefined}
        cameraCount={appCameras.length}
        deviceCount={visibleDeviceCount}
        hiddenCount={hiddenCount}
        showRemotes={showRemotes}
        serverContext={
          isServerDetail
            ? {
                name: selectedServerName,
                icon: (
                  <ServerIcon
                    server={
                      selectedServer ?? {
                        kind: selectedServerId === 'home-assistant' ? 'home-assistant' : 'nvr',
                      }
                    }
                    icon={preferences.serverDevices?.[selectedServerId ?? '']?.icon}
                    size={22}
                  />
                ),
                status: serverStatus,
                activeTab: serverTab,
                admin: snapshot.user.is_admin,
                nvr: selectedServer
                  ? serverHasNvr(selectedServer)
                  : !selectedServerId?.startsWith('ssh:'),
                hubLogs: selectedServer
                  ? selectedServer.kind === 'hub' ||
                    selectedServer.kind === 'nvr' ||
                    Boolean(selectedServer.managedId)
                  : !selectedServerId?.startsWith('ssh:'),
                onTabChange: (tab) => {
                  setServerTab(tab);
                  setSidebarOpen(false);
                  scrollRef.current?.scrollTo({ top: 0 });
                },
                onBack: () => {
                  setSelectedServerId(undefined);
                  setSelectedServer(undefined);
                  setServerTab('overview');
                },
              }
            : undefined
        }
      />
      {sidebarOpen && (
        <Pressable
          className="sidebar-scrim"
          ariaLabel="Close navigation"
          onPress={() => setSidebarOpen(false)}
        />
      )}
      <Box semantic="main" className="main-panel">
        <Topbar
          route={route}
          heading={isServerDetail ? selectedServerName : heading}
          homeName={snapshot.config.location_name}
          mode={mode}
          notificationCount={homeNotices.notifications.length}
          attentionCount={appAttention.length}
          userName={snapshot.user.name}
          onOpenNavigation={() => setSidebarOpen(true)}
          onSearch={() => setSearchOpen((open) => !open)}
          go={go}
        />
        <Spotlight
          isOpen={searchOpen}
          demo={mode === 'demo'}
          serverDevices={preferences.serverDevices}
          scope={`${haus.session?.url ?? mode}:${String(snapshot.user.id ?? '')}`}
          favorites={preferences.favorites}
          actions={[
            {
              id: 'add-device',
              title: 'Add a device',
              subtitle: 'Connect a camera or another accessory',
              keywords: 'pair camera integration',
              icon: <Plus size={17} />,
              onAction: () => (mode === 'demo' ? setConnectOpen(true) : setAddDeviceOpen(true)),
            },
            {
              id: 'servers',
              title: 'Servers',
              subtitle: 'Storage, backups and home services',
              keywords: 'nvr recordings disk cpu ram',
              icon: <Server size={17} />,
              onAction: () => go({ kind: 'servers' }),
            },
            {
              id: 'integrations',
              title: 'Manage integrations',
              subtitle: 'Connections and accounts in your home',
              keywords: 'xiaomi hue eufy',
              icon: <Plug size={17} />,
              onAction: () => go({ kind: 'integrations' }),
            },
            {
              id: 'settings',
              title: 'Settings',
              subtitle: 'Appearance and preferences',
              keywords: 'theme dark light system',
              icon: <Settings size={17} />,
              onAction: () => go({ kind: 'settings' }),
            },
            {
              id: 'scenes',
              title: 'Scenes',
              subtitle: 'Create or edit a scene',
              keywords: 'automation accessories',
              icon: <Sparkles size={17} />,
              onAction: () => go({ kind: 'scenes' }),
            },
            {
              id: 'hidden',
              title: 'Hidden devices',
              subtitle: 'Find devices hidden from Haus',
              keywords: 'show restore visibility',
              icon: <Eye size={17} />,
              onAction: () => go({ kind: 'hidden' }),
            },
            {
              id: 'rooms',
              title: 'Manage rooms',
              subtitle: 'Names, icons and devices',
              keywords: 'move organize',
              icon: <House size={17} />,
              onAction: () => go({ kind: 'rooms' }),
            },
          ]}
          query={searchQuery}
          model={model}
          categories={navigationCategories}
          accessories={visibleAccessories}
          cameras={appCameras}
          scenes={appScenes}
          onQueryChange={setSearchQuery}
          onClose={() => {
            setSearchOpen(false);
            setSearchQuery('');
          }}
          onOpenAccessory={openAccessory}
          onOpenCamera={setCamera}
          onOpenRoom={(id) => go({ kind: 'room', id })}
          onOpenCategory={(id) => go({ kind: 'category', id })}
          onOpenScenes={() => go({ kind: 'scenes' })}
          onOpenServer={(id) => {
            go({ kind: 'servers' });
            setSelectedServerId(id);
          }}
        />
        {haus.homeState !== 'ready' && (
          <HomeStartup
            failed={haus.homeState === 'error'}
            errorMessage={haus.homeError}
            onRetry={() => void haus.refresh()}
            onConnect={() => setConnectOpen(true)}
          />
        )}
        <HausScrollArea
          hidden={haus.homeState !== 'ready'}
          isEnabled={!camera}
          className="main-scroll"
          orientation="vertical"
          size={SCROLL_SHADOW_PRESETS.main}
          edges={isHomeOverview && !isServerDetail ? ['bottom'] : ['top', 'bottom']}
          ref={scrollRef}
        >
          <Box
            className={`page-content ${isHomeOverview ? 'home-overview' : ''} ${isServerDetail ? 'server-detail-page' : ''} ${isServerDetail && serverTab === 'storage' ? 'server-disks-page' : ''} ${isServerDetail && serverTab === 'services' ? 'server-services-page' : ''} ${isServerDetail && (serverTab === 'terminal' || serverTab === 'logs') ? 'server-terminal-workspace' : ''}`}
          >
            <Box className="page-heading" hidden={isServerDetail}>
              <Box>
                <Box className="eyebrow">
                  {isServers
                    ? 'HOME SERVERS'
                    : isHomeOverview
                      ? 'HAUS OVERVIEW'
                      : route.kind === 'room'
                        ? 'ROOM OVERVIEW'
                        : route.kind === 'hidden'
                          ? 'DEVICE VISIBILITY'
                          : 'THOUGHTFULLY CONNECTED'}
                </Box>
                {room ? (
                  <Box className="page-title-line">
                    <RoomIconPicker
                      name={room.name}
                      value={roomIcons[room.id]}
                      onChange={(icon) => setRoomIcon(room.id, icon)}
                    />
                    <Heading level={1}>{heading}</Heading>
                  </Box>
                ) : (
                  <Heading level={1}>{heading}</Heading>
                )}
                <Text semantic="p">
                  {route.kind === 'home'
                    ? 'Your home. A little closer.'
                    : route.kind === 'category'
                      ? `${filtered.length} ${filtered.length === 1 ? 'device' : 'devices'} in ${categoryRoomCount} ${categoryRoomCount === 1 ? 'room' : 'rooms'}${categoryActiveCount ? ` · ${categoryActiveCount} active` : ''}`
                      : route.kind === 'room'
                        ? `${filtered.length} devices${roomCameras.length ? ` · ${roomCameras.length} ${roomCameras.length === 1 ? 'camera' : 'cameras'}` : ''} · Make yourself comfortable.`
                        : route.kind === 'rooms'
                          ? 'Create rooms, choose icons and keep devices together.'
                          : route.kind === 'devices'
                            ? 'Find, rename and organize devices across your home.'
                            : route.kind === 'hidden'
                              ? `${hiddenCount} ${hiddenCount === 1 ? 'item' : 'items'} hidden from Haus. Restore any of them whenever you like.`
                              : route.kind === 'nvr' || route.kind === 'servers'
                                ? 'The machines that keep your home running.'
                                : route.kind === 'settings'
                                  ? 'A home that works your way.'
                                  : route.kind === 'statistics'
                                    ? mode === 'demo'
                                      ? 'Connect your Haus Hub to explore long-term sensor history.'
                                      : 'Long-term sensor statistics recorded by your home.'
                                    : 'Your home, thoughtfully connected.'}
                </Text>
              </Box>
              <Box
                className="heading-actions"
                boxRef={isServers ? setServerActionsContainer : undefined}
              >
                {!isHomeOverview && (
                  <Pressable
                    className="icon-button back-button"
                    ariaLabel="Back to home"
                    onPress={() => go({ kind: 'home' })}
                  >
                    <ArrowLeft size={20} />
                  </Pressable>
                )}
                {mode === 'live' && !isServers && (
                  <Pressable
                    className="icon-button"
                    ariaLabel="Refresh home"
                    title="Refresh home devices"
                    onPress={() => void haus.refresh()}
                  >
                    <RefreshCw size={17} />
                  </Pressable>
                )}
                {route.kind === 'room' && room && (
                  <Deferred>
                    <features.RoomHeaderActions
                      roomId={room.id}
                      snapshot={snapshot}
                      registry={haus.registry}
                      notify={notify}
                      onDeleted={() => go({ kind: 'rooms' })}
                    />
                  </Deferred>
                )}
                {(!isServers || mode === 'demo') && (
                  <HausButton
                    aria-label={mode === 'demo' ? 'Connect your home' : 'Add device'}
                    className="add-button"
                    variant="outline"
                    onPress={() =>
                      mode === 'demo' ? setConnectOpen(true) : setAddDeviceOpen(true)
                    }
                  >
                    <Plus size={17} />
                    <Text>{mode === 'demo' ? 'Connect your home' : 'Add device'}</Text>
                  </HausButton>
                )}
              </Box>
            </Box>
            {isHomeOverview && !isServerDetail && (
              <HomeCategoryDock
                categories={[
                  ...homeCategoryItems.filter((category) => category.id !== 'other'),
                  { id: 'servers', name: 'Servers', summary: 'Storage & services' },
                  ...homeCategoryItems.filter((category) => category.id === 'other'),
                ]}
                selected={isServers ? 'servers' : route.kind === 'category' ? route.id : null}
                onSelect={(id) =>
                  go(
                    id === 'servers'
                      ? { kind: 'servers' }
                      : id
                        ? { kind: 'category', id }
                        : { kind: 'home' },
                  )
                }
              />
            )}
            {route.kind === 'home' && (
              <HomeOverview
                key={haus.session?.url ?? 'demo'}
                mode={mode}
                preferences={preferences}
                homeCameras={homeCameras}
                sortedHomeScenes={sortedHomeScenes}
                homeQuickControls={homeQuickControls}
                hasHomeFavorites={hasHomeFavorites}
                homeAttention={homeAttention}
                homeRooms={homeRooms}
                scrollRef={scrollRef}
                go={go}
                renderGrid={renderGrid}
                renderCameras={renderCameras}
                renderScenes={renderScenes}
                homeCamerasForRoom={homeCamerasForRoom}
                setRoomIcon={setRoomIcon}
                serverRooms={orderedRooms}
                serverDevices={preferences.serverDevices ?? {}}
                onOpenServer={(id) => {
                  go({ kind: 'servers' });
                  setSelectedServerId(id);
                }}
                onServerDeviceChange={saveServerDevice}
              />
            )}
            {route.kind === 'category' && (
              <Box className="home-filter-content" key={route.id}>
                {route.id === 'media' && (
                  <MediaCategoryBanner haus={haus} onOpenStudio={() => go({ kind: 'audio' })} />
                )}
                {route.id === 'security' && homeCameras.length > 0 && (
                  <Section
                    className="home-section-unboxed overview-cameras"
                    title="Cameras"
                    subtitle={`${homeCameras.length} views of home.`}
                    action="All cameras"
                    onAction={() => go({ kind: 'cameras' })}
                  >
                    {renderCameras(homeCameras)}
                  </Section>
                )}
                {filtered.length > 0 ? (
                  renderGroupedGrid(filtered, 'room')
                ) : (
                  <Empty
                    icon={<LayoutGrid />}
                    title="No devices on Home"
                    description="Devices in this category will appear here when added to Home view."
                  />
                )}
              </Box>
            )}
            {['room', 'favorites', 'hidden'].includes(route.kind) && (
              <>
                {route.kind === 'room' && roomCameras.length > 0 && (
                  <Section
                    className="home-section-unboxed"
                    title="Cameras in this room"
                    subtitle={`${roomCameras.length} ${roomCameras.length === 1 ? 'camera' : 'cameras'} assigned to this room.`}
                    action="All cameras"
                    onAction={() => go({ kind: 'cameras' })}
                  >
                    {renderCameras(roomCameras, true)}
                  </Section>
                )}
                {route.kind === 'room' && effectiveRoomCategory === 'all' && (
                  <Deferred>
                    <RoomServers
                      key={`${haus.session?.url ?? 'demo'}:${route.id}`}
                      demo={mode === 'demo'}
                      areaId={route.id}
                      rooms={model.rooms}
                      serverDevices={preferences.serverDevices ?? {}}
                      onServerDeviceChange={saveServerDevice}
                      onOpen={(id) => {
                        go({ kind: 'servers' });
                        setSelectedServerId(id);
                      }}
                    />
                  </Deferred>
                )}
                {route.kind === 'room' && scenesForRoom(route.id).length > 0 && (
                  <Section
                    className="home-section-unboxed"
                    title="Scenes for this room"
                    subtitle="Run a scene without leaving the room."
                    action="All scenes"
                    onAction={() => go({ kind: 'scenes' })}
                  >
                    {renderScenes(scenesForRoom(route.id))}
                  </Section>
                )}
                {route.kind === 'room' && (
                  <RoomCategoryBar
                    roomCategories={roomCategories}
                    filtered={filtered}
                    allItems={roomAllAccessories}
                    services={snapshot.services}
                    effectiveRoomCategory={effectiveRoomCategory}
                    roomTemperatureLabel={roomTemperatureLabel}
                    onSelect={setRoomCategory}
                  />
                )}
                {route.kind === 'favorites' && (
                  <>
                    <ServerCollection
                      demo={mode === 'demo'}
                      rooms={model.rooms}
                      preferences={preferences.serverDevices ?? {}}
                      mode="favorites"
                      onOpen={(id) => {
                        go({ kind: 'servers' });
                        setSelectedServerId(id);
                      }}
                      onSave={saveServerDevice}
                    />
                    {!favorites.length && !hasServerFavorites && (
                      <Text semantic="p" className="page-tip">
                        <Heart size={16} />
                        Open a device or server and add it to Favorites.
                      </Text>
                    )}
                  </>
                )}
                {route.kind === 'hidden' ? (
                  <>
                    {hiddenServerCount > 0 && (
                      <ServerCollection
                        key={haus.session?.url ?? 'demo'}
                        demo={mode === 'demo'}
                        rooms={model.rooms}
                        preferences={preferences.serverDevices ?? {}}
                        mode="hidden"
                        onOpen={(id) => {
                          go({ kind: 'servers' });
                          setSelectedServerId(id);
                        }}
                        onSave={saveServerDevice}
                      />
                    )}
                    {filtered.length > 0 && renderGroupedGrid(filtered, 'room', true)}
                    {hiddenCameraMatches.length > 0 && (
                      <Box semantic="section" className="device-group">
                        <Box className="device-group-heading">
                          <Text className="device-group-icon">
                            <Radio size={16} />
                          </Text>
                          <Heading level={2}>Cameras</Heading>
                          <Text className="device-group-count">
                            {hiddenCameraMatches.length}{' '}
                            {hiddenCameraMatches.length === 1 ? 'camera' : 'cameras'}
                          </Text>
                          <Text className="device-group-rule" />
                        </Box>
                        <Box className="hidden-camera-grid">
                          {hiddenCameraMatches.map((item, index) => (
                            <Box
                              semantic="article"
                              className="hidden-camera-tile"
                              key={item.entity_id}
                            >
                              <Pressable
                                className="hidden-camera-preview"
                                onPress={() => setCamera(item)}
                              >
                                <CameraPreview entity={item} demo={mode === 'demo'} index={index} />
                                <Text>{String(item.attributes.friendly_name ?? 'Camera')}</Text>
                              </Pressable>
                              <Pressable
                                className="tile-restore"
                                onPress={() => restoreFromApp(item.entity_id)}
                              >
                                <Eye size={14} />
                                Restore to app
                              </Pressable>
                            </Box>
                          ))}
                        </Box>
                      </Box>
                    )}
                    {hiddenSceneMatches.length > 0 && (
                      <Box semantic="section" className="device-group">
                        <Box className="device-group-heading">
                          <Text className="device-group-icon">
                            <Sparkles size={16} />
                          </Text>
                          <Heading level={2}>Scenes</Heading>
                          <Text className="device-group-count">
                            {hiddenSceneMatches.length}{' '}
                            {hiddenSceneMatches.length === 1 ? 'scene' : 'scenes'}
                          </Text>
                          <Text className="device-group-rule" />
                        </Box>
                        {renderScenes(hiddenSceneMatches, false, true)}
                      </Box>
                    )}
                    {!filtered.length &&
                      !hiddenServerCount &&
                      !hiddenCameraMatches.length &&
                      !hiddenSceneMatches.length && (
                        <Empty
                          icon={hiddenCount ? <Eye /> : <Archive />}
                          title={hiddenCount ? 'No matching items' : 'Nothing hidden'}
                          description={
                            hiddenCount
                              ? 'Try another device, scene or room name.'
                              : 'Devices and scenes you hide from Haus will be kept here, ready to restore.'
                          }
                        />
                      )}
                  </>
                ) : (
                  <>
                    {((route.kind === 'favorites' ? favorites : filtered).length > 0 ||
                      showRoomCategory) &&
                      (route.kind === 'room' ? (
                        effectiveRoomCategory === 'all' ? (
                          renderGroupedGrid(filtered, 'category')
                        ) : (
                          <Deferred>
                            <features.RoomCategorySection
                              roomId={route.id}
                              categoryId={effectiveRoomCategory}
                              items={roomAllAccessories}
                              services={snapshot.services}
                              renderItems={(items, scope) =>
                                renderGrid(items, false, 'accessory-grid', scope)
                              }
                            />
                          </Deferred>
                        )
                      ) : route.kind === 'category' || route.kind === 'favorites' ? (
                        renderGroupedGrid(route.kind === 'favorites' ? favorites : filtered, 'room')
                      ) : (
                        renderGrid(filtered, false, 'accessory-grid', `scope:${route.kind}`)
                      ))}
                    {!(route.kind === 'favorites' ? favorites : filtered).length &&
                      !showRoomCategory &&
                      (route.kind !== 'favorites' || !hasServerFavorites) && (
                        <Empty
                          icon={<Search />}
                          title="Make this space yours"
                          description="Accessories appear here as you add them to your home."
                          action={
                            route.kind === 'room' && room ? (
                              <Deferred>
                                <features.RoomEmptyAction
                                  roomId={room.id}
                                  snapshot={snapshot}
                                  registry={haus.registry}
                                  notify={notify}
                                />
                              </Deferred>
                            ) : undefined
                          }
                        />
                      )}
                  </>
                )}
              </>
            )}
            {route.kind === 'statistics' && (
              <Deferred>
                <features.StatisticsPanel mode={mode} states={snapshot.states} />
              </Deferred>
            )}
            {route.kind === 'scenes' && (
              <SceneCollection
                scenes={appScenes}
                snapshot={snapshot}
                model={model}
                onRun={sceneRun}
                openServer={openServer}
                library
                {...sceneControls}
              />
            )}
            <MediaHost {...{ route, haus }} />
            <RemotesHost {...{ route, haus }} />
            {route.kind === 'rooms' && (
              <Deferred>
                <features.RoomsPage
                  snapshot={snapshot}
                  registry={haus.registry}
                  roomIcons={roomIcons}
                  onIcon={setRoomIcon}
                  onOpen={(id) => go({ kind: 'room', id })}
                  onDevices={() => go({ kind: 'devices', areaId: 'unassigned' })}
                  notify={notify}
                />
              </Deferred>
            )}
            {route.kind === 'devices' && (
              <Deferred>
                <features.DeviceInventory
                  key={route.areaId ?? 'all'}
                  initialArea={route.areaId}
                  snapshot={snapshot}
                  accessories={model.accessories}
                  onOpen={openAccessory}
                  registry={haus.registry}
                  notify={notify}
                  onAdd={() => setAddDeviceOpen(true)}
                />
              </Deferred>
            )}
            {(route.kind === 'integrations' || route.kind === 'addons') && (
              <Deferred>
                <features.ConnectionsPage
                  key={route.kind}
                  kind={route.kind}
                  demo={mode === 'demo'}
                  snapshot={snapshot}
                  initialSection={route.kind === 'integrations' ? route.section : null}
                  onAdd={() => setAddDeviceOpen(true)}
                  onOpenDevice={actions.openDevice}
                  onRefreshSnapshot={() => void haus.refresh()}
                />
              </Deferred>
            )}
            {route.kind === 'cameras' &&
              (appCameras.length ? (
                renderCameras()
              ) : (
                <Empty
                  icon={<Radio />}
                  title="No cameras in Haus"
                  description="Cameras you hide from the app can be restored from Hidden."
                />
              ))}
            {route.kind === 'attention' && (
              <Deferred>
                <features.AttentionPage
                  homeNotices={homeNotices}
                  appAttention={appAttention}
                  onOpenEntity={actions.openEntity}
                  notify={notify}
                  openServer={openServer}
                  onReviewNotice={(kind) =>
                    go({ kind: 'integrations', section: kind === 'update' ? 'updates' : 'repairs' })
                  }
                />
              </Deferred>
            )}
            {route.kind === 'automations' && (
              <AutomationsPage
                states={snapshot.states}
                snapshot={snapshot}
                demo={mode === 'demo'}
                onSaved={() => void haus.refresh()}
                onAction={run}
                openServer={openServer}
              />
            )}
            {(route.kind === 'nvr' || route.kind === 'servers') && (
              <Deferred>
                <features.ServersPage
                  key={haus.session?.url ?? 'demo'}
                  demo={mode === 'demo'}
                  admin={snapshot.user.is_admin}
                  rooms={model.rooms}
                  roomIcons={roomIcons}
                  onOpenRoom={(id) => go({ kind: 'room', id })}
                  scrollRef={scrollRef}
                  actionsContainer={serverActionsContainer}
                  serverDevices={preferences.serverDevices}
                  onServerDeviceChange={saveServerDevice}
                  initialServerId={selectedServerId}
                  onOpenServer={(id) => {
                    setSelectedServerId(id);
                    setServerTab('overview');
                    scrollRef.current?.scrollTo({ top: 0 });
                  }}
                  onServerChange={setSelectedServer}
                  onServerStatusChange={setServerStatus}
                  activeTab={serverTab}
                  onTabChange={setServerTab}
                  contextualNavigation={isServerDetail}
                />
              </Deferred>
            )}
            {route.kind === 'settings' && (
              <Deferred>
                <features.SettingsPage
                  mode={mode}
                  snapshot={snapshot}
                  status={status}
                  preferences={preferences}
                  preferenceSync={haus.preferenceSync}
                  session={haus.session}
                  savePreferences={haus.savePreferences}
                  onConnect={() => setConnectOpen(true)}
                  onDisconnect={haus.disconnect}
                  go={go}
                />
              </Deferred>
            )}
            <Box semantic="footer" className="page-footer">
              <Text>
                <House size={14} /> A little closer to home.
              </Text>
              {mode === 'demo' && <Text>Sample home · Changes stay in this demo</Text>}
            </Box>
          </Box>
        </HausScrollArea>
      </Box>
      {addDeviceOpen && (
        <Deferred overlay>
          <features.AddDeviceFlow
            onApps={() => go({ kind: 'addons' })}
            onClose={() => setAddDeviceOpen(false)}
            demo={mode === 'demo'}
            snapshot={snapshot}
            onDone={() => void haus.refresh()}
            onConnect={() => setConnectOpen(true)}
          />
        </Deferred>
      )}
      {accessory && (
        <Deferred overlay>
          <features.DeviceControl
            key={accessory.primaryEntityId}
            accessory={accessory}
            snapshot={snapshot}
            favorite={isFavorite(accessory)}
            demo={mode === 'demo'}
            initialEntityId={controllerEntityId ?? undefined}
            theme={haus.appearance}
            hiddenFromHome={homeHidden(accessory)}
            hiddenFromApp={appHidden(accessory)}
            onClose={() => {
              setSelected(null);
              setControllerEntityId(null);
            }}
            onAction={run}
            onFavorite={() => toggleFavorite(accessory)}
            onToggleHomeVisibility={() => toggleHomeVisibility(accessory)}
            onToggleAppVisibility={() => toggleAppVisibility(accessory)}
            onMove={(areaId) => haus.updateEntity(accessory.primaryEntityId, { area_id: areaId })}
            onRename={(name) => haus.updateEntity(accessory.primaryEntityId, { name })}
          />
        </Deferred>
      )}
      {lightGroup && (
        <Deferred overlay>
          <features.LightGroupControl
            accessory={lightGroup}
            theme={haus.appearance}
            room={model.rooms.find((room) => room.id === lightGroup.areaId)?.name}
            onClose={() => setSelectedLightGroup(null)}
            onAction={(action) => runLightGroup(lightGroup, action)}
            onOpenMember={(member) => {
              setSelectedLightGroup(null);
              openAccessory(member);
            }}
            onSeparate={() => separateLights(lightGroup)}
          />
        </Deferred>
      )}
      {camera && (
        <Deferred overlay>
          <features.CameraModal
            talkProviderHint={cameraProviderHint(snapshot, camera.entity_id)}
            room={model.rooms.find((room) => room.id === cameraOwner(camera)?.areaId)?.name}
            entity={model.cameras.find((item) => item.entity_id === camera.entity_id) ?? camera}
            demo={mode === 'demo'}
            onClose={() => setCamera(null)}
            serverUrl={haus.session?.url}
            related={relatedCameraAccessories(model.accessories, camera.entity_id)}
            hiddenFromHome={
              cameraOwner(camera)
                ? homeHidden(cameraOwner(camera)!)
                : hiddenHomeIds.has(camera.entity_id)
            }
            hiddenFromApp={
              cameraOwner(camera)
                ? appHidden(cameraOwner(camera)!)
                : hiddenAppIds.has(camera.entity_id)
            }
            onToggleHomeVisibility={() =>
              toggleHomeVisibility(cameraOwner(camera) ?? camera.entity_id)
            }
            onToggleAppVisibility={() => {
              toggleAppVisibility(cameraOwner(camera) ?? camera.entity_id);
              setCamera(null);
            }}
            onOpenRelated={(entityId) => {
              const owner = cameraOwner(camera);
              if (!owner) return;
              setControllerEntityId(entityId);
              setSelected(owner.primaryEntityId);
              setCamera(null);
            }}
            onAction={run}
          />
        </Deferred>
      )}
      {creatingRoom && (
        <Deferred overlay>
          <features.RoomCreateDialog
            areas={snapshot.areas}
            registry={haus.registry}
            onClose={() => setCreatingRoom(false)}
            onCreated={(area) => {
              setCreatingRoom(false);
              notify(`${area.name} created.`);
              go({ kind: 'room', id: area.area_id });
            }}
          />
        </Deferred>
      )}
      {connectOpen && (
        <Deferred overlay>
          <features.ConnectDialog
            currentUrl={haus.session?.url}
            onClose={() => setConnectOpen(false)}
            connect={haus.connect}
            beginPairing={haus.beginPairing}
            onConnected={() => {
              setConnectOpen(false);
              notify('Welcome home. You’re connected.');
            }}
          />
        </Deferred>
      )}
      {activePairing && (
        <Deferred overlay>
          <features.PairingRequestDialog request={activePairing} onDismiss={dismissPairing} />
        </Deferred>
      )}
      {storyboardMode !== 'closed' && (
        <HausComponentStoryboard
          rendererName="Electron React-DOM"
          peekMode={storyboardMode === 'peek'}
          onClose={() => setStoryboardMode('closed')}
        />
      )}
      <AppNotifications notifications={haus.notifications} />
      {contextMenu && (
        <ContextMenu
          items={contextMenu.items}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => closeContextMenu()}
          onAction={(id) => handleContextAction(id, contextMenu.accessory)}
        />
      )}
    </Box>
  );
}
