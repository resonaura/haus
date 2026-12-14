/*
 * Haus — A thoughtful home
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Module, type DynamicModule, type ModuleMetadata } from '@nestjs/common';
import {
  ProvidersController,
  PROVIDERS_SERVICE,
  type IProvidersService,
} from './providers.controller.js';
import type { NativeCameraSources } from '../camera/control/sources.js';
import { NativeProviders } from './native.js';
import { NativeProviderService } from './service.js';
import { AppAccessories } from './accessories.js';
import { AppAccessoriesController } from './apps.controller.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { NativeGraph } from './graph/service.js';
import { createLocalAppBridgeHints } from './local-hints.js';
import { NATIVE_CAMERA_SOURCES, NATIVE_ENTITIES, NATIVE_MIGRATION } from './ports.js';
import { HAUS_GOVEE_SERVICE, HausGoveeService } from '../integrations/govee.service.js';
import type { NativeEntities } from '@haus/ha/node/native-entities';
import type { NativeMigration } from '@haus/ha/node/native-migration';

export { PROVIDERS_SERVICE, HAUS_GOVEE_SERVICE, HausGoveeService, type IProvidersService };

export interface ProviderExtension {
  imports?: ModuleMetadata['imports'];
  controllers?: ModuleMetadata['controllers'];
}

@Module({
  controllers: [ProvidersController],
  providers: [
    {
      provide: PROVIDERS_SERVICE,
      useValue: undefined,
    },
    HausGoveeService,
    { provide: HAUS_GOVEE_SERVICE, useExisting: HausGoveeService },
  ],
  exports: [PROVIDERS_SERVICE, HAUS_GOVEE_SERVICE, HausGoveeService],
})
export class ProvidersModule {
  /**
   * The composition root supplies the module that binds the native provider graph and camera
   * sources (today CamerasModule) plus camera-specific provider routes, so this generic module
   * never imports the camera domain (Phase 78 §9).
   */
  static forRoot(service?: IProvidersService, native: ProviderExtension = {}): DynamicModule {
    return {
      module: ProvidersModule,
      controllers: service
        ? [ProvidersController]
        : [ProvidersController, AppAccessoriesController, ...(native.controllers ?? [])],
      imports: service ? [] : (native.imports ?? []),
      providers: service
        ? [{ provide: PROVIDERS_SERVICE, useValue: service }]
        : [
            HausGoveeService,
            { provide: HAUS_GOVEE_SERVICE, useExisting: HausGoveeService },
            {
              provide: AppAccessories,
              useFactory: (
                home: StandaloneHomeService,
                providers: NativeProviders,
                sources: NativeCameraSources,
                graph: NativeGraph,
              ) =>
                new AppAccessories(
                  home,
                  providers,
                  sources,
                  () => {
                    const registry = graph.registry();
                    return { ...registry, cameras: sources.merge(registry) };
                  },
                  undefined,
                  undefined,
                  graph,
                ),
              inject: [
                STANDALONE_HOME_SERVICE,
                NativeProviders,
                NATIVE_CAMERA_SOURCES,
                NativeGraph,
              ],
            },
            {
              provide: PROVIDERS_SERVICE,
              useFactory: (
                providers: NativeProviders,
                sources: NativeCameraSources,
                graph: NativeGraph,
                nativeEntities?: NativeEntities,
                nativeMigration?: NativeMigration,
                home?: StandaloneHomeService,
              ) =>
                new NativeProviderService(
                  providers,
                  sources,
                  { standalone: true, localBridgeHints: createLocalAppBridgeHints(home) },
                  graph,
                  nativeEntities,
                  nativeMigration,
                ),
              inject: [
                NativeProviders,
                NATIVE_CAMERA_SOURCES,
                NativeGraph,
                { token: NATIVE_ENTITIES, optional: true },
                { token: NATIVE_MIGRATION, optional: true },
                { token: STANDALONE_HOME_SERVICE, optional: true },
              ],
            },
          ],
      exports: [PROVIDERS_SERVICE, HAUS_GOVEE_SERVICE, HausGoveeService],
    };
  }
}
