/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { orderClusterCandidateUrls } from '@haus/core/pairing';
export interface AuthenticatedClusterPayload {
  readonly coordinatorUrl?: string;
  readonly endpoints?: readonly { readonly url?: string }[];
}

export function extractClusterUrls(
  reachedUrl: string,
  existingUrls: readonly string[] | undefined,
  cluster: unknown,
): { readonly primaryUrl: string; readonly clusterUrls?: readonly string[] } {
  const cleanReached = reachedUrl.replace(/\/+$/, '');
  if (!cluster || typeof cluster !== 'object') {
    const merged = orderClusterCandidateUrls(cleanReached, existingUrls);
    return {
      primaryUrl: cleanReached,
      ...(merged.length > 1 ? { clusterUrls: merged } : {}),
    };
  }
  const typed = cluster as AuthenticatedClusterPayload;
  const endpointUrls = Array.isArray(typed.endpoints)
    ? typed.endpoints
        .map((ep) => (typeof ep?.url === 'string' ? ep.url.trim() : ''))
        .filter(Boolean)
    : [];
  const merged = orderClusterCandidateUrls(
    cleanReached,
    [...(existingUrls ?? []), ...endpointUrls],
    typeof typed.coordinatorUrl === 'string' ? typed.coordinatorUrl : undefined,
  );
  return {
    primaryUrl: cleanReached,
    ...(merged.length > 1 ? { clusterUrls: merged } : {}),
  };
}

