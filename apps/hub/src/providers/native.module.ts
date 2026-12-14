/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Module, type Provider } from '@nestjs/common';
import { CATALOG_TRANSACTIONS } from '../storage/storage.module.js';
import type { Transactions } from '../storage/transactions.js';
import { CameraCatalog } from '../storage/cameras/catalog.js';
import { OrmIdentities } from '../storage/identity.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { NativeProviders } from './native.js';
import { NativeGraph } from './graph/service.js';
import { NativeGraphIdentity } from './graph/identity.js';
import { NATIVE_CAMERA_SOURCES, type NativeCameraSourcesPort } from './ports.js';

/*
 * Generic native device providers (Phase 78 §9.1): bridge inventories, their identity catalog
 * and the device graph. CamerasModule reuses these providers and binds NATIVE_CAMERA_SOURCES
 * to the real camera sources; a Hub profile without cameras mounts NativeProvidersModule,
 * which binds sources that expose no cameras.
 */
export const nativeProviderProviders: Provider[] = [
  {
    provide: CameraCatalog,
    useFactory: async (transactions: Transactions): Promise<CameraCatalog> => {
      const catalog = new CameraCatalog(transactions);
      await catalog.initialize();
      return catalog;
    },
    inject: [CATALOG_TRANSACTIONS],
  },
  {
    provide: NativeProviders,
    useFactory: (catalog: CameraCatalog): NativeProviders => new NativeProviders({ catalog }),
    inject: [CameraCatalog],
  },
  {
    provide: NativeGraph,
    useFactory: (
      home: StandaloneHomeService | undefined,
      providers: NativeProviders,
      sources: NativeCameraSourcesPort,
      transactions: Transactions,
    ) =>
      home
        ? new NativeGraph(
            home,
            providers,
            sources,
            new NativeGraphIdentity(
              new OrmIdentities(transactions),
              () => home.devices.listDevices(),
              process.env.HAUS_HOME_ID ?? 'home-default',
            ),
          )
        : undefined,
    inject: [
      { token: STANDALONE_HOME_SERVICE, optional: true },
      NativeProviders,
      NATIVE_CAMERA_SOURCES,
      CATALOG_TRANSACTIONS,
    ],
  },
];

/** Camera sources for a Hub without the camera feature: bridges expose no cameras here. */
export const NO_CAMERA_SOURCES: NativeCameraSourcesPort = {
  rows: () => [],
  preview: () => [],
  import: () => Promise.reject(new Error('camera_feature_disabled')),
  merge: () => [],
};

@Module({
  providers: [
    ...nativeProviderProviders,
    { provide: NATIVE_CAMERA_SOURCES, useValue: NO_CAMERA_SOURCES },
  ],
  exports: [CameraCatalog, NativeProviders, NativeGraph, NATIVE_CAMERA_SOURCES],
})
export class NativeProvidersModule {}
