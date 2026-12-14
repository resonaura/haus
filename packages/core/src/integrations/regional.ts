/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CountryCatalogEntry, RegionalFirmwareProfile } from './schema.js';
import { REGIONAL_FIRMWARE_PROFILES } from './regional-profiles.js';
import { COUNTRIES_AMERICAS_WEST_EU } from './regional-countries-a.js';
import { COUNTRIES_EAST_EU_NORDIC_APAC } from './regional-countries-b.js';
import { COUNTRIES_ASIA_ANZ_MEA_LATAM } from './regional-countries-c.js';

export { REGIONAL_FIRMWARE_PROFILES };

export const COUNTRY_CATALOG: readonly CountryCatalogEntry[] = [
  ...COUNTRIES_AMERICAS_WEST_EU,
  ...COUNTRIES_EAST_EU_NORDIC_APAC,
  ...COUNTRIES_ASIA_ANZ_MEA_LATAM,
];

export function getCountryCatalog(code: string): CountryCatalogEntry | undefined {
  return COUNTRY_CATALOG.find((c) => c.code === code.trim().toUpperCase());
}

export function getRegionalFirmwareProfile(profileId: string): RegionalFirmwareProfile | undefined {
  return REGIONAL_FIRMWARE_PROFILES.find((p) => p.id === profileId.trim().toLowerCase());
}

export function getRecommendedProfileForCountry(countryCode: string): RegionalFirmwareProfile {
  const entry = getCountryCatalog(countryCode);
  return (
    (entry ? getRegionalFirmwareProfile(entry.regionProfileId) : undefined) ??
    REGIONAL_FIRMWARE_PROFILES[0]!
  );
}
