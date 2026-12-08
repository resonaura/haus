/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { HostMediaManagementPort } from '@haus/core/media';
import type { AlertsTransport } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import { RegistryController } from '@haus/ha/ui/registry';
import type { BrandIconPort, PortableServersManagementPort } from '@haus/ui/components';
import type { WebHubTransport } from '../api/client.js';
import type { WebHubConnection } from './connection.js';
import { createWebServersPort } from './servers.js';

export interface WebRuntimePorts {
  readonly registry: RegistryController;
  readonly alertsTransport: AlertsTransport;
  readonly managementPort: HostMediaManagementPort;
  readonly serversPort: PortableServersManagementPort;
  readonly brandIcons: BrandIconPort;
}

export function createWebRuntimePorts(options: {
  readonly transport: WebHubTransport;
  readonly connection: WebHubConnection;
  readonly getConfirmedSnapshot: () => Snapshot | null;
  readonly commitSnapshot: (snapshot: Snapshot) => void;
  readonly getGeneration: () => number;
  readonly isConnected: () => boolean;
  readonly requestRpc: <T = unknown>(message: Record<string, unknown>) => Promise<T>;
  readonly subscribeBrandInvalidation: (listener: (revision?: string) => void) => () => void;
}): WebRuntimePorts {
  const registry = new RegistryController({
    snapshot: () => {
      const current = options.getConfirmedSnapshot();
      if (!current) throw new Error('Home is still loading.');
      return current;
    },
    context: () => ({
      mode: 'live',
      generation: options.getGeneration(),
      status: options.isConnected() ? 'connected' : 'disconnected',
    }),
    commit: (mutate) => {
      const current = options.getConfirmedSnapshot();
      if (!current) return;
      options.commitSnapshot(mutate(current));
    },
    request: options.requestRpc,
  });

  const alertsTransport: AlertsTransport = {
    get connected() {
      return options.isConnected();
    },
    supportsPairingRequests: true,
    reportNotificationLoadError: false,
    request: options.requestRpc,
    management: (input) => options.connection.management(input),
  };

  const managementPort: HostMediaManagementPort = {
    management: (input) => options.connection.management(input),
    callService: (action) => options.requestRpc({ type: 'call_service', ...action }),
    startSystemAudio: (_routeId, onError) => {
      onError(new Error('System audio capture requires the Haus desktop app.'));
      return () => undefined;
    },
  };

  const serversPort = createWebServersPort(options.transport);

  const brandIcons: BrandIconPort = {
    resolveTile: (kind, id, style, hint) =>
      options.connection.brandIcons.resolveTile(kind, id, style, hint),
    resolveSource: (kind, id, dark, hint) =>
      options.connection.brandIcons.resolve(kind, id, dark, hint),
    subscribeInvalidation: options.subscribeBrandInvalidation,
  };

  return { registry, alertsTransport, managementPort, serversPort, brandIcons };
}
