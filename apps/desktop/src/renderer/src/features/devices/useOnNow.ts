/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, type RefObject } from 'react';
import { isActiveLight } from '@haus/ha/view/room-devices';
import { useOnNow as useSharedOnNow } from '@haus/ui/controls';
import type { HausAccessory } from '../../model';

export function useOnNow(
  items: HausAccessory[],
  enabled: boolean,
  userDismissedRef?: RefObject<Map<string, number>>,
) {
  const getId = useCallback((item: HausAccessory) => item.id, []);
  const isAvailable = useCallback((item: HausAccessory) => item.availability === 'available', []);
  return useSharedOnNow({
    items,
    enabled,
    getId,
    isActive: isActiveLight,
    isAvailable,
    userDismissedRef,
  });
}
