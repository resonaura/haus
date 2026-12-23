/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { orderClusterCandidateUrls } from '@haus/core/pairing';

interface MobileClusterPayload {
  readonly coordinatorUrl?: string;
  readonly endpoints?: readonly { readonly url?: string }[];
}

/** Every address at which the home may be, the one that worked first. */
export function mergeMobileClusterUrls(
  reachedUrl: string,
  existing: readonly string[] | undefined,
  cluster: unknown,
): readonly string[] | undefined {
  const cleanReached = reachedUrl.replace(/\/+$/, '');
  const typed =
    cluster && typeof cluster === 'object' ? (cluster as MobileClusterPayload) : undefined;
  const endpointUrls = Array.isArray(typed?.endpoints)
    ? typed.endpoints
        .map((ep) => (typeof ep?.url === 'string' ? ep.url.trim() : ''))
        .filter(Boolean)
    : [];
  const merged = orderClusterCandidateUrls(
    cleanReached,
    [...(existing ?? []), ...endpointUrls],
    typeof typed?.coordinatorUrl === 'string' ? typed.coordinatorUrl : undefined,
  );
  return merged.length > 1 ? merged : undefined;
}
