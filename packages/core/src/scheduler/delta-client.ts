/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { LiveDeltaEnvelope } from './state-cache.js';

/** Client/store helper applying an incoming delta envelope with gap detection. */
export function applyDeltaEnvelopeToMap(
  targetStates: Map<string, Record<string, unknown>>,
  targetRevisions: Map<string, number>,
  envelope: LiveDeltaEnvelope,
  lastKnownHomeRevision: number,
): { nextHomeRevision: number; needsSnapshot: boolean; appliedEndpoints: readonly string[] } {
  if (envelope.mode === 'snapshot' || envelope.mode === 'resync_required') {
    if (envelope.fullStates) {
      targetStates.clear();
      targetRevisions.clear();
      for (const [epId, state] of Object.entries(envelope.fullStates)) {
        targetStates.set(epId, { ...state });
        targetRevisions.set(epId, envelope.homeRevision);
      }
      return {
        nextHomeRevision: envelope.homeRevision,
        needsSnapshot: false,
        appliedEndpoints: Object.keys(envelope.fullStates),
      };
    }
    return { nextHomeRevision: lastKnownHomeRevision, needsSnapshot: true, appliedEndpoints: [] };
  }

  const applied = new Set<string>();
  for (const delta of envelope.deltas) {
    const currentRev = targetRevisions.get(delta.endpointId) ?? 0;
    if (delta.rev <= currentRev) continue;
    if (currentRev > 0 && delta.prevRev > currentRev) {
      return {
        nextHomeRevision: lastKnownHomeRevision,
        needsSnapshot: true,
        appliedEndpoints: Array.from(applied),
      };
    }
    const existing = { ...targetStates.get(delta.endpointId) };
    for (const [k, v] of Object.entries(delta.changed)) existing[k] = v;
    if (delta.removed) {
      for (const k of delta.removed) delete existing[k];
    }
    targetStates.set(delta.endpointId, existing);
    targetRevisions.set(delta.endpointId, delta.rev);
    applied.add(delta.endpointId);
  }

  return {
    nextHomeRevision: Math.max(lastKnownHomeRevision, envelope.homeRevision),
    needsSnapshot: false,
    appliedEndpoints: Array.from(applied),
  };
}
