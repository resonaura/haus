/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Module, type DynamicModule } from '@nestjs/common';
import { HealthModule } from './health/health.module.js';
import { DocsModule } from './docs/docs.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ControlModule } from './control/control.module.js';
import { PreferencesModule } from './preferences/preferences.module.js';
import { ServersModule } from './servers/servers.module.js';
import { ClusterModule } from './cluster/cluster.module.js';
import { BackupsModule } from './backup/backups.module.js';
import { StatusModule } from './status/status.module.js';
import { isExplicitHaAppliance } from './status/status.service.js';
import { KitsuneModule } from './kitsune/kitsune.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { HaCamerasModule } from './ha/ha.module.js';
import { CamerasModule } from './camera/camera.module.js';
import { CameraReconnectController } from './camera/reconnect.js';
import { StreamModule } from './stream/stream.module.js';
import { EventsModule } from './events/events.module.js';
import { RecordingModule } from './events/recording.module.js';
import { RecordingRuntimeModule } from './events/runtime.module.js';
import type { LocalCameraNode } from './camera/sessions/types.js';
import { LiveModule } from './live/live.module.js';
import { HomeModule } from './home/home.module.js';
import { SyncModule } from './sync/sync.module.js';
import { MqttModule } from './mqtt/mqtt.module.js';
import { MatterModule } from './matter/matter.module.js';
import { HomeKitControllerModule } from './homekit/homekit.module.js';
import { CommissioningModule } from './commissioning/commissioning.module.js';
import { StatsModule } from './stats/stats.module.js';
import { StorageModule } from './storage/storage.module.js';
import { WristModule } from './wrist/index.js';
import { BrandsModule } from './brands/brands.module.js';
import { MediaModule } from './media/media.module.js';
import { CapabilitiesModule } from './manifest/module.js';
import { NativeProvidersModule } from './providers/native.module.js';
import { resolveHubProfile, type HubFeature, type HubProfile } from './profile.js';
import { join } from 'node:path';

export interface AppModuleOptions {
  appliance?: string;
  apiToken?: string;
  mediaDirectory?: string;
  hubId?: string;
  eufyWsUrl?: string;
  localCameraNode?: LocalCameraNode;
  /** Runtime profile (§9.1); defaults to HAUS_HUB_PROFILE, then the full Hub. */
  profile?: HubProfile;
}

type Imports = NonNullable<DynamicModule['imports']>;

/** Domains every profile mounts: identity, home, storage, live, status, backups, coordination. */
const CORE_MODULES: Imports = [
  DocsModule,
  ControlModule,
  PreferencesModule,
  ServersModule,
  ClusterModule,
  BackupsModule,
  StatusModule,
  LiveModule,
  HomeModule,
  SyncModule,
];

/** Native protocols and controllers (Full Smart Home); commissioning is composed per profile. */
const PROTOCOL_MODULES: Imports = [MqttModule, MatterModule, HomeKitControllerModule];

@Module({})
export class AppModule {
  static forRoot(dataDirectory: string, options?: AppModuleOptions): DynamicModule {
    const haAppliance = isExplicitHaAppliance(options?.appliance);
    const profile = options?.profile ?? resolveHubProfile(process.env.HAUS_HUB_PROFILE);
    const on = (feature: HubFeature): boolean => profile.features.has(feature);
    const media = options?.mediaDirectory ?? join(dataDirectory, 'media');
    // Camera live sessions, snapshots and talkback run on the recording runtime today, so the
    // camera and NVR features mount together (resolveHubProfile makes them imply each other).
    const cameras = on('camera');
    const smartHome = on('smart-home');
    // One object, so brands, media and the root share a single commissioning instance.
    const commissioning = CommissioningModule.forRoot(on('kitsune') ? [KitsuneModule] : []);
    return {
      module: AppModule,
      imports: [
        HealthModule.forRoot(haAppliance ? 'ha-appliance' : 'standalone'),
        CapabilitiesModule.forRoot({ disabled: profile.disabled }),
        AuthModule.forRoot(
          options?.apiToken || options?.hubId
            ? { apiToken: options.apiToken, hubId: options.hubId }
            : undefined,
          { dataDirectory },
        ),
        StorageModule.forRoot({
          databasePath: join(dataDirectory, 'haus.sqlite'),
          dataDirectory,
        }),
        StatsModule.forRoot({ dbPath: join(dataDirectory, 'hub-stats.sqlite') }),
        ...CORE_MODULES,
        ...(smartHome
          ? [...PROTOCOL_MODULES, commissioning, BrandsModule.forRoot([commissioning]), WristModule]
          : []),
        ...(on('kitsune') ? [KitsuneModule] : []),
        ...(on('media') ? [MediaModule.forRoot(smartHome ? [commissioning] : [])] : []),
        ...(cameras
          ? [
              CamerasModule,
              StreamModule,
              EventsModule,
              RecordingModule.forRoot(media),
              RecordingRuntimeModule.forRoot(
                dataDirectory,
                media,
                options?.eufyWsUrl,
                options?.localCameraNode,
              ),
              ...(haAppliance ? [HaCamerasModule.forRoot()] : []),
            ]
          : []),
        // Generic device providers; camera-specific provider routes only with cameras.
        ...(cameras
          ? [
              ProvidersModule.forRoot(undefined, {
                imports: [CamerasModule],
                controllers: [CameraReconnectController],
              }),
            ]
          : smartHome
            ? [ProvidersModule.forRoot(undefined, { imports: [NativeProvidersModule] })]
            : []),
      ],
    };
  }
}
