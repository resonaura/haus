/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  USABLE_CAPABILITY_STATES,
  type CapabilityEntry,
  type CapabilityManifest,
  type CapabilityProvider,
} from './manifest.js';
import type { CapabilityId } from './registry.js';

/**
 * One capability evaluation shared by Desktop, Mobile, Web and the Hub (Phase 78 §50).
 *
 * - `local`: this Hub serves it.
 * - `cluster`: another Hub in the cluster serves it; show it as cluster-provided.
 * - `client`: a connected app serves it only while connected; never present it as autonomous.
 * - `setup`: supported and built in, but not configured yet; offer setup.
 * - `unavailable`: temporarily unusable; keep the user's settings and show the reason.
 * - `hidden`: this Hub cannot provide it; show no controls, poll nothing, call nothing.
 */
export type CapabilityPresentation =
  'local' | 'cluster' | 'client' | 'setup' | 'unavailable' | 'hidden';

export interface CapabilityView {
  readonly presentation: CapabilityPresentation;
  readonly experimental: boolean;
  readonly provider?: CapabilityProvider;
  readonly reason?: string;
}

export function capabilityEntry(
  manifest: Pick<CapabilityManifest, 'capabilities'> | undefined,
  id: CapabilityId,
): CapabilityEntry | undefined {
  return manifest?.capabilities.find((entry) => entry.id === id);
}

export function viewCapability(
  manifest: Pick<CapabilityManifest, 'capabilities'> | undefined,
  id: CapabilityId,
): CapabilityView {
  const found = capabilityEntry(manifest, id);
  if (!found) return { presentation: 'hidden', experimental: false };
  const experimental = found.experimental === true;
  const base = { experimental, provider: found.provider, reason: found.reason };
  switch (found.state) {
    case 'available':
      return { ...base, presentation: 'local' };
    case 'delegated':
      return { ...base, presentation: 'cluster' };
    case 'client-assisted':
      return { ...base, presentation: 'client' };
    case 'unconfigured':
      return { ...base, presentation: 'setup' };
    case 'unavailable':
      return { ...base, presentation: 'unavailable' };
    default:
      return { presentation: 'hidden', experimental, reason: found.reason };
  }
}

/** Whether a request needing `id` can be served now, by this Hub or a declared provider. */
export function isCapabilityUsable(
  manifest: Pick<CapabilityManifest, 'capabilities'> | undefined,
  id: CapabilityId,
): boolean {
  const found = capabilityEntry(manifest, id);
  return found !== undefined && USABLE_CAPABILITY_STATES.has(found.state);
}

/** Whether this Hub itself serves `id` (not a cluster peer or client). */
export function isCapabilityLocal(
  manifest: Pick<CapabilityManifest, 'capabilities'> | undefined,
  id: CapabilityId,
): boolean {
  return capabilityEntry(manifest, id)?.state === 'available';
}

export type WorkloadAdmission =
  | { readonly admitted: true }
  | {
      readonly admitted: false;
      readonly missing: readonly CapabilityId[];
      /** Cluster Hubs that serve every missing capability, if any. */
      readonly delegateTo?: string;
    };

/**
 * Decide whether this Hub may host a workload that needs `required` locally (Phase 78 §51,
 * §23.3). Delegated or client-assisted capabilities do not count: a workload placed here must
 * run here. When one cluster provider covers every missing capability it is named as target.
 */
export function admitWorkload(
  manifest: Pick<CapabilityManifest, 'capabilities'>,
  required: readonly CapabilityId[],
): WorkloadAdmission {
  const missing = required.filter((id) => !isCapabilityLocal(manifest, id));
  if (missing.length === 0) return { admitted: true };
  const providers = new Set<string>();
  for (const id of missing) {
    const found = capabilityEntry(manifest, id);
    if (found?.state === 'delegated' && found.provider?.kind === 'cluster')
      providers.add(found.provider.id);
    else providers.add('');
  }
  const [only] = providers;
  return providers.size === 1 && only
    ? { admitted: false, missing, delegateTo: only }
    : { admitted: false, missing };
}
