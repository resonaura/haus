/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Module, type DynamicModule } from '@nestjs/common';
import { join, resolve } from 'node:path';
import { deriveDeviceHausAddress } from '@haus/core';
import { mediaInputArguments } from '@haus/media/pipeline';
import { BackupCatalog } from '../backup/catalog.js';
import { Backups } from '../backup/backups.js';
import { ClusterCatalog } from '../cluster/catalog.js';
import { Cluster } from './replication/cluster.js';
import { CamerasModule } from '../camera/camera.module.js';
import { CameraAvailability } from '../camera/control/availability.js';
import { WarmStreams } from '../camera/control/warm.js';
import { NvrCameraSessions } from '../camera/sessions/sessions.js';
import type { LocalCameraNode } from '../camera/sessions/types.js';
import { nvrCameraSource } from '../camera/source-url.js';
import { CameraCatalog } from '../storage/cameras/catalog.js';
import { NativeCameraSources } from '../camera/control/sources.js';
import { IntegratedCameraSources } from '../camera/control/integrated.js';
import { CameraSnapshots } from '../camera/control/snapshots.js';
import { createTalkback, type Talkback } from '../camera/control/talkback.js';
import {
  handleExternalTalkbackRedirect,
  hasExternalCameraTalkbackRoute,
} from '../camera/control/talkback-redirect.js';
import {
  PREFERENCES_SERVICE,
  type IPreferencesService,
} from '../preferences/preferences.controller.js';
import { HUB_MEDIA_SERVICE, type HubMediaService } from '../media/media.service.js';
import { CAMERA_SNAPSHOTS, CAMERA_TALKBACK } from '../camera/tokens.js';
import { CAMERA_HOMEKIT, CAMERA_RECORDER, CAMERA_RECORDING_SYNC } from '../camera/ports.js';
import { NativeCameraControls } from '../camera/control/native.js';
import { cameraSpotlight } from '../camera/control/spotlight.js';
import { cameraOperating } from '../camera/control/operating.js';
import { HomeKitCameras } from '../camera/homekit.js';
import { StandaloneHaClient } from '../ha/client.js';
import { CameraActivity } from '../camera/control/activity.js';
import { Motion } from '../camera/motion/motion.js';
import type { RecorderCamera } from './recorder/types.js';
import type { BridgeSnapshotSource } from '@haus/media/snapshot';
import { Recorder } from './recorder/recorder.js';
import { RecordingOwner } from './owner.js';
import {
  RECORDING_BACKUPS,
  RECORDING_CAMERAS,
  RECORDING_CLUSTER,
  RECORDING_CONFIG,
  RECORDING_SESSIONS,
} from './tokens.js';
import { activityProviders } from './activity.js';
import { maintenanceProviders } from './maintenance.js';
import { stopRecordingRuntime } from './recorder/stop.js';
import { defaults, loadHubOptions, type HubOptions } from '../platform/options.js';
import { CatalogLifetime } from '../storage/lifetime.js';
import { CATALOG_TRANSACTIONS } from '../storage/storage.module.js';
import type { Transactions } from '../storage/transactions.js';
import { RecordingStore } from './recording.store.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';

export {
  RECORDING_BACKUPS,
  RECORDING_CAMERAS,
  RECORDING_CLUSTER,
  RECORDING_CONFIG,
  RECORDING_SESSIONS,
  CAMERA_SNAPSHOTS,
  CAMERA_TALKBACK,
  CameraSnapshots,
  HomeKitCameras,
  NvrCameraSessions,
  WarmStreams,
};

/**
 * Owns the recording cluster and backup engines on the shared catalog. Both stop before
 * recording stores and the connection close, so late replication cannot touch a closed catalog.
 */
@Module({})
export class RecordingRuntimeModule {
  static forRoot(
    dataDirectory: string,
    mediaDirectory = join(dataDirectory, 'media'),
    eufyWsUrl = '',
    localCameraNode?: LocalCameraNode,
  ): DynamicModule {
    if (!dataDirectory.trim()) throw Error('invalid_recording_data_directory');
    const data = resolve(dataDirectory);
    const media = resolve(mediaDirectory);
    return {
      module: RecordingRuntimeModule,
      global: true,
      imports: [CamerasModule],
      providers: [
        {
          provide: RECORDING_CONFIG,
          useFactory: async () => {
            const options = await loadHubOptions(data).catch(() => defaults);
            return {
              ...options,
              data,
              media,
              ...(eufyWsUrl ? { eufy_ws_url: eufyWsUrl } : {}),
              standalone: true,
            };
          },
        },
        {
          provide: RECORDING_BACKUPS,
          inject: [CatalogLifetime, CATALOG_TRANSACTIONS, RecordingStore],
          useFactory: async (
            lifetime: CatalogLifetime,
            transactions: Transactions,
            store: RecordingStore,
          ): Promise<Backups> => {
            const backups = new Backups(
              { data, standalone: true },
              store,
              new BackupCatalog(transactions),
            );
            await backups.initialize();
            lifetime.defer(() => backups.stop());
            return backups;
          },
        },
        {
          provide: RECORDING_CLUSTER,
          inject: [CatalogLifetime, CATALOG_TRANSACTIONS, RecordingStore, RECORDING_BACKUPS],
          useFactory: async (
            lifetime: CatalogLifetime,
            transactions: Transactions,
            store: RecordingStore,
            backups: Backups,
          ): Promise<Cluster> => {
            const cluster = new Cluster(store, backups, {
              catalog: new ClusterCatalog(transactions),
            });
            await cluster.initialize();
            lifetime.defer(() => cluster.stop());
            return cluster;
          },
        },
        {
          provide: RECORDING_CAMERAS,
          inject: [
            NativeCameraSources,
            IntegratedCameraSources,
            RecordingStore,
            { token: STANDALONE_HOME_SERVICE, optional: true },
          ],
          useFactory:
            (
              sources: NativeCameraSources,
              integrated: IntegratedCameraSources,
              store: RecordingStore,
              homeService?: StandaloneHomeService,
            ) =>
            () => {
              const overrides = store.overridesSnapshot();
              const enrich = <
                T extends {
                  id: string;
                  name?: string;
                  manufacturer?: string;
                  model?: string;
                  hausId?: string;
                  areaId?: string;
                  nativeProvider?: { manufacturer?: string; model?: string };
                  playbackSource?: { manufacturer?: string; model?: string };
                },
              >(
                camera: T,
              ): T => {
                const device = homeService?.getDevice(camera.id);
                const name = device?.name || camera.name;
                const manufacturer =
                  device?.manufacturer ||
                  camera.manufacturer ||
                  camera.nativeProvider?.manufacturer ||
                  camera.playbackSource?.manufacturer;
                const model =
                  device?.model ||
                  camera.model ||
                  camera.nativeProvider?.model ||
                  camera.playbackSource?.model;
                const hausId =
                  device?.address ||
                  camera.hausId ||
                  deriveDeviceHausAddress({
                    category: 'cameras',
                    areaId: device?.roomId ?? camera.areaId,
                    deviceName: name ?? camera.id,
                    deviceId: camera.id,
                  });
                return {
                  ...camera,
                  ...(name ? { name } : {}),
                  ...(manufacturer ? { manufacturer } : {}),
                  ...(model ? { model } : {}),
                  ...(hausId ? { hausId } : {}),
                };
              };
              const native = sources
                .merge({ cameras: [], devices: [], entities: [], states: [] }, overrides)
                .map((camera) => enrich(camera));
              const seen = new Set(native.map((camera) => camera.id));
              const extra = integrated
                .recordingCameras(overrides)
                .filter((camera) => !seen.has(camera.id))
                .map((camera) => enrich(camera));
              return [...native, ...extra];
            },
        },
        {
          provide: RECORDING_SESSIONS,
          inject: [
            CatalogLifetime,
            RecordingStore,
            RECORDING_CLUSTER,
            CameraCatalog,
            RECORDING_CAMERAS,
            RECORDING_CONFIG,
          ],
          useFactory: (
            lifetime: CatalogLifetime,
            store: RecordingStore,
            cluster: Cluster,
            catalog: CameraCatalog,
            cameras: () => ReturnType<NativeCameraSources['merge']>,
            config: HubOptions,
          ): NvrCameraSessions => {
            const sessions = new NvrCameraSessions({
              config,
              store,
              catalog,
              cluster,
              localNode: localCameraNode,
              registry: () => ({ cameras: cameras() }),
            });
            lifetime.defer(() => sessions.stop());
            return sessions;
          },
        },
        {
          provide: NvrCameraSessions,
          useExisting: RECORDING_SESSIONS,
        },
        {
          provide: Recorder,
          inject: [
            CatalogLifetime,
            RecordingStore,
            RECORDING_CLUSTER,
            RECORDING_SESSIONS,
            RECORDING_CONFIG,
            { token: LIVE_SERVICE, optional: true },
          ],
          useFactory: (
            lifetime: CatalogLifetime,
            store: RecordingStore,
            cluster: Cluster,
            sessions: NvrCameraSessions,
            config: HubOptions & { data: string; media: string },
            live?: LiveService,
          ): Recorder => {
            const recorder = new Recorder(
              config,
              {
                recordingInput: async (camera) => {
                  const source = nvrCameraSource(
                    sessions.camera(camera.id) ?? camera,
                    {},
                    {
                      local: true,
                    },
                  );
                  return {
                    url: source.url,
                    kind: 'rtsp',
                    inputArguments: mediaInputArguments({ rtspTransport: 'tcp' }),
                  };
                },
              },
              store,
              () => {
                live?.publish('cameras');
              },
              {
                prepareRemote: (event, options) => cluster.preparePlayback(event, options),
                capture: sessions,
                captureEnabled: () => cluster.nodes().some((node) => node.enabled),
              },
            );
            lifetime.defer(() => stopRecordingRuntime(recorder, sessions));
            return recorder;
          },
        },
        {
          provide: CameraSnapshots,
          inject: [CatalogLifetime, RECORDING_CONFIG, RECORDING_SESSIONS, NativeCameraSources],
          useFactory: (
            lifetime: CatalogLifetime,
            config: { data: string },
            sessions: NvrCameraSessions,
            nativeSources: NativeCameraSources,
          ) => {
            const snapshots = new CameraSnapshots({
              config,
              sessions,
              bridgeSource: (camera) =>
                camera.nativeProvider
                  ? (nativeSources.snapshot(
                      camera as { id: string; nativeProvider: { bridgeId: string } },
                    ) as BridgeSnapshotSource | undefined)
                  : undefined,
            });
            lifetime.defer(() => snapshots.stop());
            return snapshots;
          },
        },
        {
          provide: CAMERA_SNAPSHOTS,
          useExisting: CameraSnapshots,
        },
        {
          provide: CAMERA_TALKBACK,
          inject: [
            CatalogLifetime,
            RECORDING_CONFIG,
            { token: STANDALONE_HOME_SERVICE, optional: true },
          ],
          useFactory: (
            lifetime: CatalogLifetime,
            config: { token?: string; eufy_ws_url?: string },
            homeService?: StandaloneHomeService,
          ) => {
            const talkback = createTalkback({
              config: {
                token: config.token,
                get eufy_ws_url() {
                  return (
                    config.eufy_ws_url?.trim() ||
                    process.env.HAUS_EUFY_WS_URL?.trim() ||
                    (homeService?.appManager.isAppRunning('eufy-security-ws')
                      ? 'ws://127.0.0.1:3791'
                      : undefined)
                  );
                },
              },
            });
            lifetime.defer(() => talkback.stopAll());
            return talkback;
          },
        },
        {
          provide: HomeKitCameras,
          inject: [
            CatalogLifetime,
            RECORDING_CONFIG,
            RecordingStore,
            RECORDING_CLUSTER,
            RECORDING_SESSIONS,
            RECORDING_CAMERAS,
            CameraActivity,
            CAMERA_TALKBACK,
            CameraSnapshots,
            CATALOG_TRANSACTIONS,
            NativeCameraControls,
            StandaloneHaClient,
            { token: PREFERENCES_SERVICE, optional: true },
            { token: HUB_MEDIA_SERVICE, optional: true },
          ],
          useFactory: async (
            lifetime: CatalogLifetime,
            config: { data: string; homekit_address?: string },
            store: RecordingStore,
            cluster: Cluster,
            sessions: NvrCameraSessions,
            cameras: () => RecorderCamera[],
            activity: CameraActivity,
            talkback: Talkback,
            snapshots: CameraSnapshots,
            transactions: Transactions,
            nativeControls: NativeCameraControls,
            ha: StandaloneHaClient,
            preferences?: IPreferencesService,
            mediaService?: HubMediaService,
          ): Promise<HomeKitCameras> => {
            await store.overrides().catch(() => ({}));
            const registry = () => ({ cameras: cameras(), devices: [], entities: [], states: [] });
            const externalTalkBusy = new Set<string>();
            const homekitTalkback: Talkback = {
              stopAll: () => talkback.stopAll(),
              available: async (camera, reg) =>
                (await hasExternalCameraTalkbackRoute(camera.id, preferences)) ||
                (await talkback.available(camera, reg)),
              stream: async (camera, reg, req, res) => {
                if (
                  await handleExternalTalkbackRedirect({
                    cameraId: camera.id,
                    req,
                    res,
                    busySet: externalTalkBusy,
                    preferences,
                    mediaService,
                  })
                )
                  return;
                await talkback.stream(camera, reg, req, res);
              },
            };
            const homekit = new HomeKitCameras({
              config,
              store: { overrides: () => store.overridesSnapshot() },
              cluster: cluster as ConstructorParameters<typeof HomeKitCameras>[0]['cluster'],
              sessions,
              registry: () =>
                registry() as unknown as ReturnType<
                  ConstructorParameters<typeof HomeKitCameras>[0]['registry']
                >,
              activity: activity as ConstructorParameters<typeof HomeKitCameras>[0]['activity'],
              talkback: homekitTalkback,
              snapshot: (camera) => snapshots.snapshot(camera),
              spotlight: cameraSpotlight({
                ha,
                registry,
                native: nativeControls,
              }) as ConstructorParameters<typeof HomeKitCameras>[0]['spotlight'],
              operating: cameraOperating({
                ha,
                registry,
                native: nativeControls,
              }) as ConstructorParameters<typeof HomeKitCameras>[0]['operating'],
              identityTransactions: transactions,
            });
            await homekit.initialize();
            const previousOnActivity = activity.onActivity;
            const onActivity = (cameraId: string) => {
              previousOnActivity?.(cameraId);
              homekit.syncMotion(cameraId);
            };
            activity.onActivity = onActivity;
            lifetime.defer(async () => {
              if (activity.onActivity === onActivity) activity.onActivity = previousOnActivity;
              await homekit.stop();
            });
            return homekit;
          },
        },
        ...activityProviders(),
        ...maintenanceProviders(),
        RecordingOwner,
        { provide: CAMERA_RECORDER, useExisting: Recorder },
        { provide: CAMERA_RECORDING_SYNC, useExisting: RecordingOwner },
        { provide: CAMERA_HOMEKIT, useExisting: HomeKitCameras },
      ],
      exports: [
        CAMERA_HOMEKIT,
        CAMERA_RECORDER,
        CAMERA_RECORDING_SYNC,
        RECORDING_BACKUPS,
        RECORDING_CLUSTER,
        RECORDING_SESSIONS,
        NvrCameraSessions,
        Recorder,
        WarmStreams,
        CameraAvailability,
        CameraSnapshots,
        CAMERA_SNAPSHOTS,
        CAMERA_TALKBACK,
        HomeKitCameras,
        CameraActivity,
        Motion,
        RecordingOwner,
        StandaloneHaClient,
      ],
    };
  }
}
