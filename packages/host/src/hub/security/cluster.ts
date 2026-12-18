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

import type { HttpFetch } from '@haus/ipc/http';
import type { ClientSessionCredentials, ClientSessionView } from '@haus/core/auth';
export async function clusterUpdate(
  fetchFn: HttpFetch,
  current: ClientSessionCredentials,
  memberUrls: readonly string[],
  preferredCoordinatorUrl?: string,
) {
  const ordered = orderClusterCandidateUrls(
    current.hubUrl,
    [...(current.clusterUrls ?? []), ...memberUrls],
    preferredCoordinatorUrl,
  );
  if (ordered.length === 0) return;
  const targetPrimary = ordered[0]!;
  let nextHubUrl = current.hubUrl;
  if (targetPrimary !== current.hubUrl && preferredCoordinatorUrl) {
    const reachable = await probeSessionOnPeer(fetchFn, current, targetPrimary);
    if (reachable) nextHubUrl = targetPrimary;
  }
  const nextClusterUrls = ordered.length > 1 ? ordered : undefined;
  const prevKey = JSON.stringify([current.hubUrl, current.clusterUrls ?? []]);
  const nextKey = JSON.stringify([nextHubUrl, nextClusterUrls ?? []]);
  if (prevKey === nextKey) return;
  const updated: ClientSessionCredentials = {
    ...current,
    hubUrl: nextHubUrl,
    ...(nextClusterUrls ? { clusterUrls: nextClusterUrls } : {}),
  };
  return updated;
}

export async function probeSessionOnPeer(
  fetchFn: HttpFetch,
  creds: ClientSessionCredentials,
  candidateUrl: string,
): Promise<boolean> {
  try {
    const res = await fetchFn(`${candidateUrl.replace(/\/+$/, '')}/api/auth/resume`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${creds.sessionToken}`,
      },
      body: JSON.stringify({ sessionId: creds.sessionId }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { status?: string; session?: ClientSessionView };
    return Boolean(
      data.status === 'active' &&
      data.session?.sessionId === creds.sessionId &&
      data.session.homeId === creds.homeId &&
      data.session.clientId === creds.clientId,
    );
  } catch {
    return false;
  }
}
