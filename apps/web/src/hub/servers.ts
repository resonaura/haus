/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { normalizeHomeServer, type ServersStatus } from '@haus/core/servers';
import type { ClusterMeshStatusView, ServerSummaryRecord } from '@haus/core/transport';
import type { PortableServersManagementPort } from '@haus/ui/components';
import type { WebHubTransport } from '../api/client.js';

interface RawClusterStatus {
  readonly id?: string;
  readonly coordinatorId?: string;
  readonly role?: string;
  readonly epoch?: number;
  readonly fenced?: boolean;
  readonly members?: ClusterMeshStatusView['members'];
  readonly nodes?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly url?: string;
    readonly enabled: boolean;
    readonly online?: boolean;
  }>;
}

/** Browser-native Hub server & cluster management port backed by same-origin cookie + CSRF API calls. */
export function createWebServersPort(transport: WebHubTransport): PortableServersManagementPort {
  return {
    async loadServers(): Promise<ServerSummaryRecord[]> {
      const payload = await transport.api<ServersStatus>('/api/servers');
      const now = Date.now();
      return Array.isArray(payload?.servers)
        ? payload.servers.map((server) => normalizeHomeServer(server, now))
        : [];
    },

    async setServerEnabled(serverId: string, enabled: boolean): Promise<void> {
      await transport.api(`/api/cluster/nodes/${encodeURIComponent(serverId)}`, {
        method: 'PATCH',
        body: { enabled },
      });
    },

    async setStorageLimit(
      serverId: string,
      local: boolean,
      storageLimitBytes: number | null,
    ): Promise<void> {
      await transport.api(
        local
          ? '/api/servers/home-assistant'
          : `/api/cluster/nodes/${encodeURIComponent(serverId)}`,
        {
          method: 'PATCH',
          body: { storageLimitBytes },
        },
      );
    },

    async removeServer(serverId: string): Promise<void> {
      await transport.api(`/api/cluster/nodes/${encodeURIComponent(serverId)}/remove`, {
        method: 'POST',
        body: {},
      });
    },

    async loadCluster(): Promise<ClusterMeshStatusView | undefined> {
      const raw = await transport.api<RawClusterStatus>('/api/cluster').catch(() => undefined);
      const coordinatorId = raw?.coordinatorId ?? raw?.id;
      if (!raw || !coordinatorId) return undefined;
      const members =
        Array.isArray(raw.members) && raw.members.length > 0
          ? raw.members
          : (raw.nodes ?? []).map((node) => ({
              id: node.id,
              name: node.name,
              url: node.url,
              role: node.id === coordinatorId ? 'coordinator' : 'node',
              online: node.online !== false,
              enabled: node.enabled !== false,
            }));
      return {
        coordinatorId,
        role: raw.role ?? 'coordinator',
        epoch: raw.epoch ?? 1,
        fenced: Boolean(raw.fenced),
        members,
      };
    },

    async transferLeadership(targetHubId: string): Promise<void> {
      const init = await transport.api<{ readonly transferId: string }>(
        '/api/cluster/transfer/initiate',
        {
          method: 'POST',
          body: { targetHubId, preservePairing: true },
        },
      );
      try {
        await transport.api(`/api/cluster/transfer/${init.transferId}/prepare`, {
          method: 'POST',
          body: {},
        });
        await transport.api(`/api/cluster/transfer/${init.transferId}/fence`, {
          method: 'POST',
          body: {},
        });
        await transport.api(`/api/cluster/transfer/${init.transferId}/commit`, {
          method: 'POST',
          body: {},
        });
      } catch (error) {
        await transport
          .api(`/api/cluster/transfer/${init.transferId}/rollback`, {
            method: 'POST',
            body: { reason: error instanceof Error ? error.message : 'web_transfer_aborted' },
          })
          .catch(() => undefined);
        throw error;
      }
    },

    async rebalanceCluster(): Promise<void> {
      await transport.api('/api/cluster/rebalance', { method: 'POST', body: {} });
    },

    async reconcileCluster(): Promise<void> {
      await transport.api('/api/cluster/reconcile', { method: 'POST', body: {} });
    },
  };
}
