/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CredentialStore } from '@haus/ha/native-types';
import type { DiscoveryTask } from '@haus/host/discovery';
import type { HubSessionManagerDependencies } from '@haus/host/hub-session';
import { HostHomeRuntime } from '@haus/host/runtime/home-runtime';
import type { HostHomeAppearance } from '@haus/host/runtime/state';
import type { HttpFetch } from '@haus/ipc/http';
import { ingestHubMediaMetersStateChanges, type BrandIconPort } from '@haus/ui/components';
import { gpuiStateDirectory } from '../../platform/credentials.js';
import { createGpuiBrandIconsBridge } from './brand-service.js';

/** GPUIX composition root binding `HostHomeRuntime` with GPUIX state paths, brand icons, and live media meters. */
export class GpuiHomeRuntime extends HostHomeRuntime<BrandIconPort> {
  constructor(
    store: HubSessionManagerDependencies['store'] & Partial<CredentialStore>,
    fetchFn?: HttpFetch,
    discover?: (options?: { explicitHa?: boolean }) => DiscoveryTask,
    appearance?: HostHomeAppearance,
    options?: { readonly openBrowser?: (url: string, hub: string) => Promise<void> },
  ) {
    super(
      store,
      {
        stateDirectory: gpuiStateDirectory(),
        runtimeLabel: 'GPUI',
        openBrowser: options?.openBrowser,
        onMediaMeters: ingestHubMediaMetersStateChanges,
        createBrandIcons: createGpuiBrandIconsBridge,
      },
      fetchFn,
      discover,
      appearance,
    );
  }
}
