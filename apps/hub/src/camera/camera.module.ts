/*
 * Haus — A thoughtful home
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { CAMERA_SERVICE } from './tokens.js';
import type { CameraService } from './types.js';
import { CamerasController } from './camera.controller.js';
import { DefaultCameraService } from './camera.service.js';
import { CameraIntegrationService } from './integration.service.js';
import { CameraCatalog } from '../storage/cameras/catalog.js';
import { NativeProviders } from '../providers/native.js';
import { NATIVE_CAMERA_SOURCES } from '../providers/ports.js';
import { nativeProviderProviders } from '../providers/native.module.js';
import { NativeCameraSources } from './control/sources.js';
import { NativeCameraControls } from './control/native.js';
import { NativeCameraRuntime } from './control/runtime.js';
import { IntegratedCameraSources } from './control/integrated.js';
import { CameraSnapshotScheduler } from './control/snapshot-loop.js';
import { NativeGraph } from '../providers/graph/service.js';
import { PreferencesModule } from '../preferences/preferences.module.js';

@Module({
  imports: [PreferencesModule],
  controllers: [CamerasController],
  providers: [
    ...nativeProviderProviders,
    {
      provide: NativeCameraSources,
      useFactory: (providers: NativeProviders, catalog: CameraCatalog): NativeCameraSources =>
        new NativeCameraSources({ providers, catalog }),
      inject: [NativeProviders, CameraCatalog],
    },
    {
      provide: NativeCameraControls,
      useFactory: (providers: NativeProviders, sources: NativeCameraSources) =>
        new NativeCameraControls(providers, sources),
      inject: [NativeProviders, NativeCameraSources],
    },
    NativeCameraRuntime,
    IntegratedCameraSources,
    {
      provide: CAMERA_SERVICE,
      useClass: DefaultCameraService,
    },
    CameraIntegrationService,
    CameraSnapshotScheduler,
    { provide: NATIVE_CAMERA_SOURCES, useExisting: NativeCameraSources },
  ],
  exports: [
    CAMERA_SERVICE,
    CameraIntegrationService,
    CameraCatalog,
    NativeProviders,
    NativeCameraSources,
    NATIVE_CAMERA_SOURCES,
    NativeCameraControls,
    NativeCameraRuntime,
    IntegratedCameraSources,
    NativeGraph,
  ],
})
export class CamerasModule {
  static forRoot(customService?: CameraService): DynamicModule {
    return {
      module: CamerasModule,
      controllers: [CamerasController],
      providers: [
        {
          provide: CAMERA_SERVICE,
          useValue: customService ?? new DefaultCameraService(),
        },
      ],
      exports: [CAMERA_SERVICE],
    };
  }
}
