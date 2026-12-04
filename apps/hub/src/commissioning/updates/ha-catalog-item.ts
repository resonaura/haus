/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { CommissioningService } from '../service.js';
import type { UnifiedUpdateItem } from './types.js';

export async function collectHaCatalogUpdate(
  commissioning: CommissioningService,
  installing: ReadonlySet<string>,
  checkedAt: string,
): Promise<UnifiedUpdateItem[]> {
  try {
    const upstream = await commissioning.catalog.checkUpstreamVersion();
    return [
      {
        id: 'catalog:ha-integrations',
        domain: 'homeassistant',
        title: 'HA Integration Catalog',
        category: 'integration',
        installedVersion: upstream.currentVersion,
        latestVersion: upstream.latestVersion ?? upstream.currentVersion,
        updateAvailable: upstream.updateAvailable,
        canInstall: true,
        inProgress: installing.has('catalog:ha-integrations'),
        releaseUrl: 'https://github.com/home-assistant/core/releases',
        releaseSummary: upstream.updateAvailable
          ? `Catalog ${upstream.latestVersion} available (${upstream.releaseSource}); HA Core has its own update. `
          : 'Catalog is up to date; HA Core runtime updates are managed separately.',
        checkedAt,
      },
    ];
  } catch {
    return [];
  }
}
