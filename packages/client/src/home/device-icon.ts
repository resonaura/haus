/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useMemo } from 'react';
import type { Preferences } from '@haus/core/preferences';
import { toDeviceBrandIconInput } from '@haus/ha/view/home/device-icon';
import type { HausAccessory } from '@haus/ha/view/types';
import { resolveIconStyle, sanitizeIconStyle } from '@haus/icons';
import {
  resolveDeviceFallbackIconName,
  type BrandIconPort,
  type UiIconName,
} from '@haus/ui/components';

export function resolveAccessoryIconName(accessory: HausAccessory): UiIconName {
  return resolveDeviceFallbackIconName(toDeviceBrandIconInput(accessory));
}

/** Merges optional runtime brand resolvers with user icon-style preferences and a fallback port. */
export function resolveClientBrandIconPort(
  runtimePort: BrandIconPort | undefined,
  fallbackPort: BrandIconPort,
  preferences: Preferences,
  dark: boolean,
): BrandIconPort {
  const iconStyle = resolveIconStyle(
    sanitizeIconStyle({
      appearance: preferences.iconAppearance,
      variation: preferences.iconVariation,
      tintColor: preferences.iconTintColor,
    }),
    dark,
  );
  return {
    ...(runtimePort ?? fallbackPort),
    iconStyle,
  };
}

/** Memoized `BrandIconPort` reacting cleanly to theme & icon-style preferences. */
export function useClientBrandIconPort(
  runtimePort: BrandIconPort | undefined,
  fallbackPort: BrandIconPort,
  preferences: Preferences,
  dark: boolean,
): BrandIconPort {
  return useMemo(
    () => resolveClientBrandIconPort(runtimePort, fallbackPort, preferences, dark),
    [
      runtimePort,
      fallbackPort,
      preferences.iconAppearance,
      preferences.iconVariation,
      preferences.iconTintColor,
      dark,
    ],
  );
}
