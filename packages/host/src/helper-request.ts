/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { isRecord } from './validation.js';

export function isPreparationPath(path: string): boolean {
  return /^\/api\/events\/[a-f0-9-]{36}\/(prepare|prepare-next|repair)$/.test(path);
}

export function helperRequestTimeout(path: string, preparation: boolean): number {
  if (preparation) return 30000;
  if (path.endsWith('/viewer')) return 25000;
  if (path.endsWith('/viewer/close')) return 8000;
  return 120000;
}

/** Serializes a helper request body, attaching this connection's lease owner where required. */
export function helperRequestBody(
  request: { readonly path: string; readonly data?: Record<string, unknown> },
  warmOwner: string,
): string | undefined {
  const data = request.data;
  if (!data) return undefined;
  if (request.path.endsWith('/warm'))
    return JSON.stringify({
      ...data,
      owner: warmOwner + (data.preview === true ? '-preview' : ''),
    });
  if (/\/viewer(?:\/close)?$/.test(request.path))
    return JSON.stringify({ ...data, owner: warmOwner });
  return JSON.stringify(data);
}

/** Resolves whether the connected Hub advertises preview pre-heating; failures mean unsupported. */
export function probePreviewPreheat(fetchStatus: () => Promise<Response>): Promise<boolean> {
  return fetchStatus()
    .then(async (response) => {
      const status = await response.json();
      return (
        response.ok &&
        isRecord(status) &&
        isRecord(status.features) &&
        status.features.previewPreheat === true
      );
    })
    .catch(() => false);
}
