/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { TuyaStatusItem } from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The status of a device, which comes as a list of codes or as an object. */
export function normalizeStatusList(
  raw: unknown,
): ReadonlyArray<TuyaStatusItem> | Readonly<Record<string, unknown>> | undefined {
  if (Array.isArray(raw)) {
    const items: TuyaStatusItem[] = [];
    for (const entry of raw) {
      if (isRecord(entry) && typeof entry.code === 'string') {
        items.push({ code: entry.code, value: entry.value });
      }
    }
    return items;
  }
  if (isRecord(raw)) return raw;
  return undefined;
}
