/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { ManagementRequest } from '@haus/core/transport';
import type { DesktopMediaManagementPort } from '../../shared/media/port.js';
import type { HubConnection } from '../../main/hub/connection.js';
import type { HomeAssistantConnection } from '@haus/ha/native/connection';
import { observeDesktopOperation } from '../../main/logging/logger.js';
import { startDesktopMacosHalUplink } from '@haus/media/system-audio';

export function createGpuiManagementPort(options: {
  readonly sessionKind: () => 'haus-hub' | 'home-assistant';
  readonly isConnected: () => boolean;
  readonly hubConnection: HubConnection;
  readonly haConnection?: HomeAssistantConnection;
}): DesktopMediaManagementPort {
  return {
    startSystemAudio(routeId, onError, onDiagnostics) {
      if (!options.isConnected() || options.sessionKind() !== 'haus-hub') {
        throw new Error('Connect to a Haus Hub before routing system audio.');
      }
      return startDesktopMacosHalUplink({
        routeId,
        onError,
        onDiagnostics,
        hubTarget: () => {
          const url = options.hubConnection.serverUrl;
          const token = options.hubConnection.getBearerToken();
          return url && token ? { url, token } : null;
        },
      });
    },
    management<T = unknown>(input: ManagementRequest): Promise<T> {
      return observeDesktopOperation('haus:management', () => {
        if (!options.isConnected()) return Promise.reject(new Error('Connect your home first.'));
        if (options.sessionKind() === 'home-assistant' && options.haConnection) {
          return options.haConnection.management(input) as Promise<T>;
        }
        return options.hubConnection.management(input) as Promise<T>;
      });
    },
    callService(action): Promise<unknown> {
      if (!options.isConnected()) return Promise.reject(new Error('Connect your home first.'));
      const msg = { type: 'call_service', ...action };
      if (options.sessionKind() === 'home-assistant' && options.haConnection) {
        return options.haConnection.request(msg);
      }
      return options.hubConnection.request(msg);
    },
  };
}
