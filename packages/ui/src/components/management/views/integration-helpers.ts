/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  integrationFamilyKey,
  isDiscoveredFlowSource,
  isIntegrationEntryIssue,
  type DiscoveredFlowItem,
  type IntegrationDomainMetaRecord,
  type IntegrationGroupSummary,
  type RepairIssueRecord,
  type UnifiedUpdatesSummary,
} from '@haus/core/transport';
import type { BrandIconKind } from '../../brand/index.js';
import {
  filterPortableDiscoveredFlows,
  formatDiscoverySourceLabel,
  type PortableDiscoveredFlow,
} from '../../connections/discovered-panel.js';
import type { PortableIntegrationCardItem } from '../integrations-view.js';

export function runtimeIconKind(
  runtimeType?: IntegrationDomainMetaRecord['runtimeType'],
): BrandIconKind {
  if (runtimeType === 'homebridge') return 'homebridge';
  if (runtimeType === 'scrypted') return 'scrypted';
  if (runtimeType === 'custom_integration') return 'hacs';
  if (runtimeType === 'addon' || runtimeType === 'docker_app') return 'app';
  return 'integration';
}

export function buildDiscoveredFlowItems(
  flows: readonly DiscoveredFlowItem[],
  query: string,
  resolveTitle: (domain: string) => string,
): PortableDiscoveredFlow[] {
  const mapped = flows
    .filter((item) => isDiscoveredFlowSource(item.source))
    .map((item) => {
      const integrationTitle = resolveTitle(item.handler);
      return {
        flowId: item.flow_id,
        handler: item.handler,
        integrationTitle,
        deviceLabel: item.title || integrationTitle,
        source: item.source,
        sourceLabel: formatDiscoverySourceLabel(item.source),
      };
    });
  return filterPortableDiscoveredFlows(mapped, query);
}

export function buildIntegrationCards(
  visibleGroups: readonly IntegrationGroupSummary[],
  metaByDomain: ReadonlyMap<string, IntegrationDomainMetaRecord>,
  issues: readonly RepairIssueRecord[],
  updates: UnifiedUpdatesSummary | null,
  progress: readonly DiscoveredFlowItem[] = [],
): PortableIntegrationCardItem[] {
  return visibleGroups.map((group) => {
    const meta = metaByDomain.get(group.domain);
    const hasAttention = group.entries.some((entry) =>
      isIntegrationEntryIssue(entry, issues, progress),
    );
    const domainUpdate = updates?.items.find(
      (item) => item.updateAvailable && integrationFamilyKey(item.domain) === group.domain,
    );
    const first = group.entries[0]?.title ?? '';
    const second = group.entries[1]?.title ?? '';
    const deviceCount = meta?.deviceCount ?? 0;
    const accountText = `${group.entries.length} ${group.entries.length === 1 ? 'account' : 'accounts'}`;
    return {
      domain: group.domain,
      displayName: group.name,
      summary:
        deviceCount > 0
          ? `${accountText} · ${deviceCount} ${deviceCount === 1 ? 'device' : 'devices'}`
          : accountText,
      firstEntryTitle: first,
      secondEntryTitle: second,
      extraEntries: Math.max(0, group.entries.length - 2),
      entityCount: meta?.entityCount ?? 0,
      hasAttention,
      attentionLabel: 'Attention',
      hasUpdate: Boolean(domainUpdate),
      allDisabled: group.entries.every((entry) => Boolean(entry.disabled_by)),
      iconKind: runtimeIconKind(meta?.runtimeType),
      iconName: group.name,
      iconCategory: meta?.runtimeType,
      updateItem: domainUpdate,
    };
  });
}
