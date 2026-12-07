/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Preferences } from '@haus/core/preferences';
import { resolveClientBrandIconPort, useClientBrandIconPort } from '@haus/client/home';
import type { BrandIconPort } from '@haus/ui/components';
import { createGpuiStandaloneBrandIconPort } from './brand-service.js';

const DEFAULT_GPUI_BRAND_PORT: BrandIconPort = createGpuiStandaloneBrandIconPort();

/** Merges optional runtime brand resolvers with user icon-style preferences and local Skia fallback. */
export function resolveGpuiBrandIconPort(
  runtimePort: BrandIconPort | undefined,
  preferences: Preferences,
  dark: boolean,
): BrandIconPort {
  return resolveClientBrandIconPort(runtimePort, DEFAULT_GPUI_BRAND_PORT, preferences, dark);
}

/** Memoized GPUIX `BrandIconPort` reacting cleanly to theme & icon-style preferences. */
export function useGpuiBrandIconPort(
  runtimePort: BrandIconPort | undefined,
  preferences: Preferences,
  dark: boolean,
): BrandIconPort {
  return useClientBrandIconPort(runtimePort, DEFAULT_GPUI_BRAND_PORT, preferences, dark);
}
