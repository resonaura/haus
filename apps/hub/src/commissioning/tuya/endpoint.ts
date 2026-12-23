/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { assertSecureCloudEndpoint } from '@haus/core';
import { TUYA_DEFAULT_AUTH_BASE_URL } from './types.js';

/** Ensures regional Tuya API endpoints use HTTPS (HTTP allowed only for explicit loopback simulators). */
export function normalizeTuyaEndpoint(
  raw: string | undefined,
  options?: { readonly allowLoopbackHttp?: boolean },
): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return TUYA_DEFAULT_AUTH_BASE_URL;
  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  return assertSecureCloudEndpoint(candidate, { allowLoopbackHttp: options?.allowLoopbackHttp });
}
