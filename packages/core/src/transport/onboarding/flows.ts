/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '../../record.js';
import type { DiscoveredFlowItem } from '../integrations.js';

const DISCOVERY_SOURCES = new Set([
  'zeroconf',
  'ssdp',
  'dhcp',
  'bluetooth',
  'usb',
  'mqtt',
  'homekit',
  'matter',
  'discovery',
  'hassio',
  'hardware',
  'integration_discovery',
]);

export function isDiscoveredFlowSource(source?: string): boolean {
  const normalized = source?.trim().toLowerCase() ?? '';
  if (normalized === 'reauth' || normalized === 'reconfigure' || normalized === 'user') {
    return false;
  }
  return !normalized || DISCOVERY_SOURCES.has(normalized);
}

export function parseAllFlowProgress(raw: unknown): DiscoveredFlowItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DiscoveredFlowItem[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const flowId = typeof item.flow_id === 'string' ? item.flow_id : '';
    const handler = typeof item.handler === 'string' ? item.handler : '';
    if (!flowId || !handler) continue;
    const ctx = isRecord(item.context) ? item.context : undefined;
    const source = typeof ctx?.source === 'string' ? ctx.source : undefined;
    const entryId = typeof ctx?.entry_id === 'string' ? ctx.entry_id : undefined;
    const placeholders = isRecord(ctx?.title_placeholders) ? ctx.title_placeholders : undefined;
    const title = typeof placeholders?.name === 'string' ? placeholders.name : '';
    out.push({
      flow_id: flowId,
      handler,
      title,
      ...(source ? { source } : {}),
      ...(entryId ? { entry_id: entryId } : {}),
    });
  }
  return out;
}

export function parseDiscoveredFlows(raw: unknown): DiscoveredFlowItem[] {
  return parseAllFlowProgress(raw).filter((item) => isDiscoveredFlowSource(item.source));
}
