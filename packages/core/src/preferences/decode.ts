/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '../record.js';
import type { ClientVisibilityPreferences } from '../transport/visibility.js';
import { sanitizePreferences, type Preferences } from './preferences.js';
import type { SharedDocument } from './sync.js';

export function decodeSharedPreferences(input: unknown): SharedDocument {
  if (
    !isRecord(input) ||
    typeof input.revision !== 'string' ||
    !isRecord(input.value) ||
    typeof input.updatedAt !== 'number' ||
    !Number.isFinite(input.updatedAt)
  ) {
    throw new Error('The Hub returned invalid preferences.');
  }
  return {
    revision: input.revision,
    value: input.value,
    updatedAt: input.updatedAt,
    conflict: input.conflict === true,
  };
}

export function mergePreferencePatch(
  current: Preferences,
  patch: Partial<Preferences> & Partial<ClientVisibilityPreferences>,
): Preferences {
  return sanitizePreferences({ ...current, ...patch });
}
