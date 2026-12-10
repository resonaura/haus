/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { memo } from 'react';
import { buildCameraMovePreferencePatch } from '@haus/core/preferences';
import type { HassEntity } from '@haus/ha/types';
import { SCROLL_SHADOW_PRESETS } from '@kgx/host';
import { sanitizeLiquidGlassSettings } from '@kgx/ir';
import { DesktopTopbar, settingsLink } from '@haus/ui/components';
import { insets, pct, px } from '@kgx/ir';
import { Box, ProgressiveBlur, ScrollView, Stack, Text } from '@kgx/ui';
import { CameraPreviews, LiveCameraThumbnail } from '../camera/previews.js';
import { ConnectedServersView } from '../management/servers.js';
import { ConnectedMediaCategoryBanner, ConnectedUniversalMediaView } from '../media/workspace.js';
import { DeviceCards, SceneCards } from './cards.js';
import { WorkspaceCategoryRail, WorkspacePageHeader } from './header.js';
import { openCameraContextMenu, openDeviceContextMenu, openSceneContextMenu } from './menus.js';
import type { HomeDashboard, HomeDevice } from './model.js';
import { HomeRouteContent } from './routes.js';
import { ClientShell } from './shell.js';
import type { WorkspaceShellViewProps } from './workspace-types.js';

/**
 * Memoized background dashboard shell isolated from modal-only states (`query`,
 * `selectedDeviceId`, `addDevice`, `camera`, `previewScene`, `editingConfig`,
 * `fallbackMenu`, `activePairing`) so opening, closing, or typing inside modals
 * never re-renders the background workspace tree.
 */
export const WorkspaceShellView = memo(function WorkspaceShellView(p: WorkspaceShellViewProps) {
  const menuPlatform = p.platform
    ? {
        showContextMenu: p.platform.showContextMenu,
        preferNativeContextMenu: p.platform.preferNativeContextMenu,
      }
    : undefined;
  const renderDevices = (devices: readonly HomeDevice[]) =>
    devices.length ? (
      <DeviceCards
        cards={devices}
        columns={p.columns}
        snapshot={p.snapshot}
        preferences={p.preferences}
        allAccessories={p.allAccessories}
        demo={p.demo}
        disabled={p.disabled}
        canFavorite={p.canFavorite}
        externalModal
        statistics={p.statistics}
        registry={p.registry}
        onSelectId={p.onSelectDevice}
        onControl={p.onControl}
        onFavorite={p.onFavorite}
        onPreferencesPatch={p.onPreferencesPatch}
        onManage={p.onManage}
        onContextMenu={(device) =>
          openDeviceContextMenu({
            device,
            home: p.home,
            snapshot: p.snapshot,
            preferences: p.preferences,
            platform: menuPlatform,
            onFallback: p.onFallbackMenu,
            onCloseFallback: () => p.onFallbackMenu(null),
            onControl: p.onControl,
            onFavorite: p.onFavorite,
            onManage: p.onManage,
            onPreferencesPatch: p.onPreferencesPatch,
            onOpenDetails: p.onSelectDevice,
            registry: p.registry,
          })
        }
      />
    ) : (
      <Text tone="muted">No devices to show.</Text>
    );

  const renderScenes = (
    scenes: readonly HassEntity[],
    showAccessoryCount = true,
    horizontal = false,
  ) =>
    scenes.length ? (
      <SceneCards
        scenes={scenes}
        present={p.home.sceneCard}
        columns={p.columns}
        horizontal={horizontal}
        snapshot={p.snapshot}
        disabled={p.disabled}
        showAccessoryCount={showAccessoryCount}
        onControl={p.onControl}
        onContextMenu={(scene) =>
          openSceneContextMenu({
            scene,
            home: p.home,
            preferences: p.preferences,
            platform: menuPlatform,
            canEdit: Boolean(p.demo || p.snapshot.user.is_admin),
            onFallback: p.onFallbackMenu,
            onCloseFallback: () => p.onFallbackMenu(null),
            onControl: p.onControl,
            onPreviewScene: p.onPreviewScene,
            onEditScene: (target) => p.onEditConfig({ kind: 'scene', entity: target }),
            onOpenScenes: () => p.onGo('scenes'),
            onPreferencesPatch: p.onPreferencesPatch,
          })
        }
      />
    ) : (
      <Text tone="muted">No scenes to show.</Text>
    );

  const renderCameras = (cameras: HomeDashboard['cameras']) => {
    const visibleCameraIds = cameras.map((item) => item.id);
    const allCameraIds = p.home.allCameras.map((item) => item.id);
    return (
      <CameraPreviews
        cameras={cameras}
        columns={p.columns}
        demo={p.demo}
        fetchSnapshot={p.fetchCameraSnapshot}
        demoPreviewSrc={p.demoPreviewSrc}
        onOpen={p.onOpenCamera}
        onReorder={
          p.onPreferencesPatch
            ? (cameraId, direction) => {
                const patch = buildCameraMovePreferencePatch(
                  p.preferences,
                  allCameraIds,
                  visibleCameraIds,
                  cameraId,
                  direction,
                );
                if (patch) p.onPreferencesPatch?.(patch);
              }
            : undefined
        }
        onContextMenu={(cameraId) =>
          openCameraContextMenu({
            cameraId,
            visibleCameraIds,
            home: p.home,
            preferences: p.preferences,
            platform: menuPlatform,
            onFallback: p.onFallbackMenu,
            onCloseFallback: () => p.onFallbackMenu(null),
            onOpenCamera: p.onOpenCamera,
            onPreferencesPatch: p.onPreferencesPatch,
          })
        }
      />
    );
  };

  const barHeight = p.width <= 760 ? 57 : 61;
  const overlayTopbar = !p.activeServerSidebar;
  const isFullscreen = p.platform?.isFullscreen?.() ?? false;
  const topbarNode = (
    <DesktopTopbar
      homeName={p.snapshot.config.location_name}
      heading={p.activeServerSidebar?.title ?? (p.route === 'home' ? 'Overview' : p.heading)}
      userName={p.snapshot.user.name}
      demo={p.demo}
      hasAttention={p.home.attention.length + p.alertsNotices.length > 0}
      inset={p.inset}
      showMenu={false}
      windowControls={p.platform?.windowControls}
      fullscreen={isFullscreen}
      liquidGlass={sanitizeLiquidGlassSettings(p.preferences.liquidGlass)}
      underBlurHeightPx={overlayTopbar ? 22 : 0}
      hideUnderBlurPass={overlayTopbar && p.showCategoryDock}
      onSearch={p.onToggleSearch}
      onNotifications={() => p.onGo('attention')}
      onSettings={() => p.onGo('settings')}
    />
  );

  return (
    <ClientShell
      sidebar={p.sidebar}
      route={p.route}
      onSelect={p.onGo}
      dark={p.dark}
      groups={p.groups}
      footer={settingsLink}
      contextual={p.activeServerSidebar}
      expandedWidth={p.width > 760 && p.width <= 1180 ? 215 : undefined}
      fullscreen={isFullscreen}
      windowControls={p.platform?.windowControls}
      trafficLights={p.platform?.trafficLights}
      animateEntrance={p.animateEntrance}
    >
      <Box
        style={{
          layout: {
            position: 'relative',
            width: pct(100),
            height: pct(100),
            display: 'flex',
            direction: 'column',
          },
        }}
      >
        {!overlayTopbar && topbarNode}
        <ScrollView
          id="main-scroll"
          scrollId="main-scroll"
          scrollRef={p.mainScrollRef}
          orientation="vertical"
          shadowSizePx={SCROLL_SHADOW_PRESETS.main}
          edges={['bottom']}
          style={{ layout: { flexGrow: 1, minHeight: px(0), direction: 'column' } }}
        >
          {overlayTopbar && p.showCategoryDock && (
            <Box
              ariaHidden
              style={{
                layout: {
                  position: 'sticky',
                  inset: { top: px(0) },
                  height: px(0),
                  width: pct(100),
                  overflow: 'visible',
                  zIndex: 14,
                },
                pointerEvents: 'none',
              }}
            >
              <ProgressiveBlur
                edge="top"
                maxRadius={18}
                start={0}
                style={{
                  layout: {
                    position: 'absolute',
                    inset: {
                      top: px(0),
                      left: px(0),
                      right: px(0),
                    },
                    height: px(barHeight + 24),
                  },
                }}
              />
            </Box>
          )}
          <Stack
            gapPx={0}
            style={{
              layout: {
                width: pct(100),
                maxWidth: px(1420),
                padding: insets(
                  (overlayTopbar ? barHeight : 0) + (p.width <= 760 ? 22 : 27),
                  p.inset,
                  22,
                  p.inset,
                ),
              },
            }}
          >
            {!p.activeServerSidebar && (
              <WorkspacePageHeader
                category={p.category}
                room={p.room}
                roomArea={p.roomArea}
                route={p.route}
                search={p.search}
                heading={p.heading}
                demo={p.demo}
                isAdmin={Boolean(p.snapshot.user.is_admin)}
                disabled={p.disabled}
                registry={p.registry}
                onGo={p.onGo}
                onAddDevice={p.onAddDevice}
                onConnect={p.onConnect}
                onRefresh={p.onRefresh}
              />
            )}
            {p.notice}
            {p.showCategoryDock && (
              <WorkspaceCategoryRail
                categories={p.home.categories}
                route={p.route}
                activeCategory={p.category}
                bleedX={p.inset}
                stickyTopPx={overlayTopbar ? barHeight - 12 : 0}
                liquidGlass={p.preferences.liquidGlass}
                onGo={p.onGo}
              />
            )}
            <HomeRouteContent
              route={p.route}
              home={p.home}
              snapshot={p.snapshot}
              preferences={p.preferences}
              category={p.category}
              room={p.room}
              columns={p.columns}
              userLightOffRef={p.userLightOffRef}
              demo={p.demo}
              disabled={p.disabled}
              canFavorite={p.canFavorite}
              registry={p.registry}
              management={p.management}
              sessionKind={p.sessionKind}
              requestRpc={p.requestRpc}
              remotes={p.remotes}
              statistics={p.statistics}
              sessionMeta={p.sessionMeta}
              appVersion={p.appVersion}
              encodeQr={p.encodeQr}
              alertsNotices={p.alertsNotices}
              alertsError={p.alertsError}
              onDismissNotice={p.onDismissNotice}
              onOpenEntity={p.onOpenEntity}
              onOpenCamera={p.onOpenCamera}
              onGo={p.onGo}
              onControl={p.onControl}
              onApplySceneEntities={p.onApplySceneEntities}
              onSaved={p.onRefresh}
              integrationsRefreshSignal={p.integrationsRefreshSignal}
              onAddDevice={p.onAddDevice}
              onTheme={p.onTheme}
              onGrouping={p.onGrouping}
              onPreferencesPatch={p.onPreferencesPatch}
              onResetLightGroups={p.onResetLightGroups}
              onToggleDemo={p.onToggleDemo}
              onConnect={p.onConnect}
              onDisconnect={p.onDisconnect}
              openExternal={p.boundOpenExternal}
              pickTextFile={p.platform?.pickTextFile}
              renderDevices={renderDevices}
              renderScenes={renderScenes}
              renderCameras={renderCameras}
              renderHiddenCameraPreview={(camera, index) => (
                <LiveCameraThumbnail
                  cameraId={camera.id}
                  name={camera.name}
                  demo={p.demo}
                  demoScene={camera.demoScene}
                  index={index}
                  fetchSnapshot={p.fetchCameraSnapshot}
                  demoPreviewSrc={p.demoPreviewSrc}
                />
              )}
              renderAudioWorkspace={() =>
                p.renderAudioWorkspace ? (
                  p.renderAudioWorkspace({ onGo: p.onGo, onControl: p.onControl })
                ) : (
                  <ConnectedUniversalMediaView
                    snapshot={p.snapshot}
                    preferences={p.preferences}
                    management={p.management}
                    encodeQr={p.encodeQr}
                    systemAudio={p.systemAudio}
                    onControl={p.onControl}
                    onPreferencesPatch={p.onPreferencesPatch}
                    onGo={p.onGo}
                  />
                )
              }
              renderMediaCategoryBanner={() =>
                p.renderMediaCategoryBanner ? (
                  p.renderMediaCategoryBanner({ onGo: p.onGo, onControl: p.onControl })
                ) : (
                  <ConnectedMediaCategoryBanner
                    snapshot={p.snapshot}
                    preferences={p.preferences}
                    management={p.management}
                    encodeQr={p.encodeQr}
                    systemAudio={p.systemAudio}
                    onControl={p.onControl}
                    onPreferencesPatch={p.onPreferencesPatch}
                    onGo={p.onGo}
                  />
                )
              }
              renderServers={() =>
                p.renderServers ? (
                  p.renderServers({
                    columns: p.columns,
                    copyText: p.copyText,
                    onGo: p.onGo,
                    onContextualSidebarChange: p.onServerSidebarChange,
                  })
                ) : (
                  <ConnectedServersView
                    snapshot={p.snapshot}
                    preferences={p.preferences}
                    columns={p.columns}
                    demo={p.demo}
                    serversPort={p.serversPort}
                    onSaved={p.onRefresh}
                    onPreferencesPatch={p.onPreferencesPatch}
                    onGo={p.onGo}
                    onContextualSidebarChange={p.onServerSidebarChange}
                  />
                )
              }
            />
          </Stack>
        </ScrollView>
        {overlayTopbar && (
          <Box
            style={{
              layout: {
                position: 'absolute',
                inset: { top: px(0), left: px(0), right: px(0) },
                zIndex: 30,
              },
            }}
          >
            {topbarNode}
          </Box>
        )}
      </Box>
    </ClientShell>
  );
});
