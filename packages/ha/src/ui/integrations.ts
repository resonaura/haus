/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  entryNeedsAttention,
  findAttentionFlow,
  type DiscoveredFlowItem,
  type IntegrationEntryRecord,
} from '@haus/core/transport';
import type { Snapshot } from '../types.js';

export interface IntegrationEntryDeviceSummary {
  readonly id: string;
  readonly name: string;
  readonly model?: string;
  readonly manufacturer?: string;
  readonly areaName?: string;
  readonly entityCount: number;
  readonly primaryEntityId?: string;
}

export interface IntegrationEntryDetailRecord {
  readonly entryId: string;
  readonly title: string;
  readonly domain: string;
  readonly state: string;
  readonly disabledBy: string | null;
  readonly reason?: string | null;
  readonly canUnload: boolean;
  readonly supportsOptions: boolean;
  readonly supportsReconfigure?: boolean;
  readonly needsAttention: boolean;
  readonly attentionSource?: 'reauth' | 'reconfigure';
  readonly attentionFlowId?: string;
  readonly devices: readonly IntegrationEntryDeviceSummary[];
}

export function buildIntegrationEntryDetails(
  entries: readonly IntegrationEntryRecord[],
  progress: readonly DiscoveredFlowItem[],
  snapshot: Snapshot,
): IntegrationEntryDetailRecord[] {
  const areaById = new Map(snapshot.areas.map((a) => [a.area_id, a.name]));
  const entityCountByDevice = new Map<string, number>();
  const primaryEntityByDevice = new Map<string, string>();
  for (const entity of snapshot.entities) {
    if (!entity.device_id || entity.disabled_by) continue;
    entityCountByDevice.set(entity.device_id, (entityCountByDevice.get(entity.device_id) ?? 0) + 1);
    if (!primaryEntityByDevice.has(entity.device_id)) {
      primaryEntityByDevice.set(entity.device_id, entity.entity_id);
    }
  }

  return entries.map((entry) => {
    const flow = findAttentionFlow(entry, progress);
    const needsAttention = entryNeedsAttention(entry, progress);
    const devices = snapshot.devices
      .filter(
        (dev) => Array.isArray(dev.config_entries) && dev.config_entries.includes(entry.entry_id),
      )
      .map((dev) => ({
        id: dev.id,
        name: dev.name_by_user || dev.name || dev.id,
        ...(dev.model ? { model: dev.model } : {}),
        ...(dev.manufacturer ? { manufacturer: dev.manufacturer } : {}),
        ...(dev.area_id && areaById.has(dev.area_id)
          ? { areaName: areaById.get(dev.area_id) }
          : {}),
        entityCount: entityCountByDevice.get(dev.id) ?? 0,
        ...(primaryEntityByDevice.has(dev.id)
          ? { primaryEntityId: primaryEntityByDevice.get(dev.id) }
          : {}),
      }));

    return {
      entryId: entry.entry_id,
      title: entry.title,
      domain: entry.domain,
      state: entry.state,
      disabledBy: entry.disabled_by ?? null,
      reason: entry.reason,
      canUnload: entry.supports_unload !== false,
      supportsOptions: entry.supports_options !== false,
      supportsReconfigure: entry.supports_reconfigure,
      needsAttention,
      ...(flow?.source === 'reauth' || flow?.source === 'reconfigure'
        ? { attentionSource: flow.source, attentionFlowId: flow.flow_id }
        : {}),
      devices,
    };
  });
}
