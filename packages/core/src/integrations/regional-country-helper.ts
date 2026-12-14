/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CountryCatalogEntry } from './schema.js';

export const countryEntry = (
  code: string,
  name: string,
  regionProfileId: string,
  confidence: CountryCatalogEntry['confidence'],
  rankedIntegrations: readonly string[],
  oemMappings: Readonly<Record<string, string>> = {},
  notes?: string,
): CountryCatalogEntry => ({
  code,
  name,
  regionProfileId,
  confidence,
  rankedIntegrations,
  nanoRecommended: rankedIntegrations.slice(0, 5),
  oemMappings,
  ...(notes ? { notes } : {}),
});
