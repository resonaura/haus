/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { GLOBAL_INTEGRATIONS_P0_P1 } from './catalog-p0-p1.js';
import { EXCLUDED_CANDIDATES, REGIONAL_INTEGRATIONS_P2 } from './catalog-p2.js';
import type { ExcludedCandidateSpec, LogicalIntegrationSpec } from './schema.js';

export { EXCLUDED_CANDIDATES };

/** Canonical single source of truth for all upstream-verified HAUS logical integrations. */
export const UNIFIED_INTEGRATION_CATALOG: readonly LogicalIntegrationSpec[] = [
  ...GLOBAL_INTEGRATIONS_P0_P1,
  ...REGIONAL_INTEGRATIONS_P2,
];

const BY_ID = new Map<string, LogicalIntegrationSpec>(
  UNIFIED_INTEGRATION_CATALOG.map((item) => [item.id, item]),
);

const BY_DOMAIN = new Map<string, LogicalIntegrationSpec>();
for (const item of UNIFIED_INTEGRATION_CATALOG) {
  BY_DOMAIN.set(item.id.toLowerCase(), item);
  for (const domain of item.domains) {
    BY_DOMAIN.set(domain.toLowerCase(), item);
  }
}

export function getLogicalIntegration(idOrDomain: string): LogicalIntegrationSpec | undefined {
  const key = idOrDomain.trim().toLowerCase();
  return BY_ID.get(key) ?? BY_DOMAIN.get(key);
}

export function searchUnifiedCatalog(query: string): readonly LogicalIntegrationSpec[] {
  const q = query.trim().toLowerCase();
  if (!q) return UNIFIED_INTEGRATION_CATALOG;
  return UNIFIED_INTEGRATION_CATALOG.filter(
    (item) =>
      item.id.includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.brands.some((b) => b.toLowerCase().includes(q)) ||
      item.oemAliases.some((a) => a.toLowerCase().includes(q)) ||
      item.domains.some((d) => d.toLowerCase().includes(q)),
  );
}

export function getCatalogInventorySummary(): {
  readonly totalVerified: number;
  readonly haCoreBacked: number;
  readonly hacsBacked: number;
  readonly existingHausBacked: number;
  readonly implementedCount: number;
  readonly embeddedNativeCount: number;
  readonly excludedNoUpstream: number;
  readonly excluded: readonly ExcludedCandidateSpec[];
} {
  let haCoreBacked = 0;
  let hacsBacked = 0;
  let existingHausBacked = 0;
  let implementedCount = 0;
  let embeddedNativeCount = 0;
  for (const item of UNIFIED_INTEGRATION_CATALOG) {
    if (item.upstream.some((u) => u.sourceType === 'HA_CORE')) haCoreBacked += 1;
    if (item.upstream.some((u) => u.sourceType === 'HACS' || u.sourceType === 'HA_CUSTOM')) {
      hacsBacked += 1;
    }
    if (
      item.upstream.some(
        (u) => u.sourceType === 'EXISTING_HAUS' || u.sourceType === 'APPROVED_REFERENCE',
      )
    ) {
      existingHausBacked += 1;
    }
    if (item.status.includes('IMPLEMENTED')) implementedCount += 1;
    if (item.providers.some((p) => p.kind === 'embedded_native')) embeddedNativeCount += 1;
  }
  return {
    totalVerified: UNIFIED_INTEGRATION_CATALOG.length,
    haCoreBacked,
    hacsBacked,
    existingHausBacked,
    implementedCount,
    embeddedNativeCount,
    excludedNoUpstream: EXCLUDED_CANDIDATES.length,
    excluded: EXCLUDED_CANDIDATES,
  };
}
