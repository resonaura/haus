/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { LatencyComponentKind, LatencyObservation, LatencyProvenance } from '@haus/core/media';

export interface DeduplicatedObservationNote {
  readonly component: LatencyComponentKind;
  readonly source: string;
  readonly reason: string;
}

export interface EndpointLatencyAggregate {
  readonly endpointId: string;
  /**
   * Effective end-to-end presentation latency in milliseconds, or `null` when unknown.
   * Unknown latency is NEVER silently coerced to `0`.
   */
  readonly effectiveLatencyMs: number | null;
  readonly totalUncertaintyMs: number;
  readonly provenance: LatencyProvenance;
  readonly confidence: number;
  readonly hasUnknownComponents: boolean;
  readonly unknownComponents: readonly LatencyComponentKind[];
  readonly staleComponents: readonly LatencyComponentKind[];
  readonly activeObservations: readonly LatencyObservation[];
  readonly deduplicated: readonly DeduplicatedObservationNote[];
  readonly breakdownMs: Readonly<Partial<Record<LatencyComponentKind, number>>>;
}

const PROVENANCE_RANK: Readonly<Record<LatencyProvenance, number>> = {
  measured: 4,
  reported: 3,
  manual: 3,
  inferred: 2,
  unknown: 0,
};

const END_TO_END_ACOUSTIC_SUPERSEDED: ReadonlySet<LatencyComponentKind> =
  new Set<LatencyComponentKind>([
    'source-capture',
    'virtual-driver-buffer',
    'ipc-ring-buffer',
    'pcm-framing',
    'encoder-algorithmic',
    'protocol-packetization',
    'network-rtt-one-way',
    'jitter-buffer',
    'receiver-prebuffer',
    'decoder-algorithmic',
    'dsp-pipeline',
    'resampler-group-delay',
    'os-audio-stack',
    'hardware-dac-output',
    'bluetooth-transport',
  ]);

/**
 * Aggregates multi-layer `LatencyObservation` records into an honest per-endpoint latency estimate.
 * Enforces two invariants:
 *   1. Double-count prevention: never adds Bluetooth `MediaTransport1.Delay` on top of an OS stack
 *      latency that already includes Bluetooth delay, and never stacks raw component estimates or
 *      acoustic distance on top of an active end-to-end acoustic calibration measurement.
 *   2. Honest unknown representation: missing or `valueMs === null` observations keep latency
 *      explicitly `unknown` / `null` rather than defaulting to `0`.
 */
export class UnifiedLatencyAggregator {
  private readonly byEndpoint = new Map<string, Map<string, LatencyObservation>>();

  record(observation: LatencyObservation): void {
    let endpointMap = this.byEndpoint.get(observation.endpointId);
    if (!endpointMap) {
      endpointMap = new Map();
      this.byEndpoint.set(observation.endpointId, endpointMap);
    }
    const key = `${observation.component}::${observation.source}`;
    endpointMap.set(key, observation);
  }

  recordMany(observations: readonly LatencyObservation[]): void {
    for (const obs of observations) this.record(obs);
  }

  clearEndpoint(endpointId: string): void {
    this.byEndpoint.delete(endpointId);
  }

  removeComponent(endpointId: string, component: LatencyComponentKind): void {
    const endpointMap = this.byEndpoint.get(endpointId);
    if (!endpointMap) return;
    for (const [k, obs] of endpointMap) {
      if (obs.component === component) endpointMap.delete(k);
    }
  }

  listObservations(endpointId: string): readonly LatencyObservation[] {
    const endpointMap = this.byEndpoint.get(endpointId);
    return endpointMap ? [...endpointMap.values()] : [];
  }

  aggregate(endpointId: string, nowMs = Date.now()): EndpointLatencyAggregate {
    const endpointMap = this.byEndpoint.get(endpointId);
    if (!endpointMap || endpointMap.size === 0) {
      return {
        endpointId,
        effectiveLatencyMs: null,
        totalUncertaintyMs: Number.POSITIVE_INFINITY,
        provenance: 'unknown',
        confidence: 0,
        hasUnknownComponents: true,
        unknownComponents: [],
        staleComponents: [],
        activeObservations: [],
        deduplicated: [],
        breakdownMs: {},
      };
    }

    const freshByComponent = new Map<LatencyComponentKind, LatencyObservation>();
    const staleComponents: LatencyComponentKind[] = [];
    const deduplicated: DeduplicatedObservationNote[] = [];

    for (const obs of endpointMap.values()) {
      const expired =
        obs.validityMs > 0 &&
        Number.isFinite(obs.validityMs) &&
        nowMs - obs.observedAtMs > obs.validityMs;
      if (expired) {
        staleComponents.push(obs.component);
        continue;
      }
      const existing = freshByComponent.get(obs.component);
      if (!existing) {
        freshByComponent.set(obs.component, obs);
        continue;
      }
      const rankDiff = PROVENANCE_RANK[obs.provenance] - PROVENANCE_RANK[existing.provenance];
      const keepNew =
        rankDiff > 0 ||
        (rankDiff === 0 && obs.uncertaintyMs < existing.uncertaintyMs) ||
        (rankDiff === 0 &&
          obs.uncertaintyMs === existing.uncertaintyMs &&
          obs.observedAtMs >= existing.observedAtMs);
      if (keepNew) {
        deduplicated.push({
          component: existing.component,
          source: existing.source,
          reason: `superseded_by_higher_confidence_source:${obs.source}`,
        });
        freshByComponent.set(obs.component, obs);
      } else {
        deduplicated.push({
          component: obs.component,
          source: obs.source,
          reason: `superseded_by_higher_confidence_source:${existing.source}`,
        });
      }
    }

    // Build suppression set from explicit supersedes + overlap guards.
    const suppressed = new Map<LatencyComponentKind, string>();
    const acousticE2E = freshByComponent.get('acoustic-end-to-end');
    if (acousticE2E && acousticE2E.valueMs !== null && acousticE2E.provenance !== 'unknown') {
      for (const comp of END_TO_END_ACOUSTIC_SUPERSEDED) {
        suppressed.set(comp, 'covered_by_acoustic_end_to_end_measurement');
      }
      if (acousticE2E.alreadyIncludesAcousticDistance) {
        suppressed.set('acoustic-propagation', 'already_included_in_acoustic_end_to_end');
      }
      for (const comp of acousticE2E.supersedesComponents ?? []) {
        suppressed.set(comp, `superseded_by_${acousticE2E.source}`);
      }
    }

    for (const obs of freshByComponent.values()) {
      if (suppressed.has(obs.component) || obs.valueMs === null) continue;
      if (obs.supersedesComponents) {
        for (const comp of obs.supersedesComponents) {
          if (comp !== obs.component && !suppressed.has(comp)) {
            suppressed.set(comp, `superseded_by_${obs.component}:${obs.source}`);
          }
        }
      }
      if (obs.component === 'os-audio-stack' && obs.alreadyIncludesBluetoothDelay) {
        suppressed.set('bluetooth-transport', 'already_included_in_os_audio_stack_latency');
      }
    }

    const activeObservations: LatencyObservation[] = [];
    const unknownComponents: LatencyComponentKind[] = [];
    const breakdownMs: Partial<Record<LatencyComponentKind, number>> = {};

    let totalMs = 0;
    let knownCount = 0;
    let varianceSum = 0;
    let minProvenanceRank = 99;
    let bestProvenance: LatencyProvenance = 'unknown';

    for (const obs of freshByComponent.values()) {
      const suppressReason = suppressed.get(obs.component);
      if (suppressReason) {
        deduplicated.push({
          component: obs.component,
          source: obs.source,
          reason: suppressReason,
        });
        continue;
      }

      if (obs.valueMs === null || !Number.isFinite(obs.valueMs) || obs.provenance === 'unknown') {
        unknownComponents.push(obs.component);
        activeObservations.push(obs);
        continue;
      }

      activeObservations.push(obs);
      knownCount += 1;
      totalMs += obs.valueMs;
      breakdownMs[obs.component] = obs.valueMs;
      const u = Number.isFinite(obs.uncertaintyMs) ? Math.max(0, obs.uncertaintyMs) : 50;
      varianceSum += u * u;

      const rank = PROVENANCE_RANK[obs.provenance];
      if (rank < minProvenanceRank) minProvenanceRank = rank;
      if (rank > PROVENANCE_RANK[bestProvenance]) bestProvenance = obs.provenance;
    }

    if (knownCount === 0) {
      return {
        endpointId,
        effectiveLatencyMs: null,
        totalUncertaintyMs: Number.POSITIVE_INFINITY,
        provenance: 'unknown',
        confidence: 0,
        hasUnknownComponents: true,
        unknownComponents,
        staleComponents,
        activeObservations,
        deduplicated,
        breakdownMs,
      };
    }

    const totalUncertaintyMs = Math.sqrt(varianceSum);
    const hasUnknownComponents = unknownComponents.length > 0;

    // Provenance reflects weakest contributing active layer unless acoustic end-to-end is measured.
    let provenance: LatencyProvenance;
    if (acousticE2E && acousticE2E.valueMs !== null && !hasUnknownComponents) {
      provenance = 'measured';
    } else if (hasUnknownComponents) {
      provenance = bestProvenance === 'measured' ? 'inferred' : bestProvenance;
    } else if (minProvenanceRank >= 4) {
      provenance = 'measured';
    } else if (minProvenanceRank >= 3) {
      provenance = 'reported';
    } else {
      provenance = 'inferred';
    }

    const baseConf =
      provenance === 'measured'
        ? 0.96
        : provenance === 'reported'
          ? 0.82
          : provenance === 'manual'
            ? 0.78
            : 0.45;
    const unknownPenalty = hasUnknownComponents ? Math.pow(0.5, unknownComponents.length) : 1;
    const uncertaintyPenalty = 1 / (1 + totalUncertaintyMs / 40);
    const confidence = Math.max(0, Math.min(1, baseConf * unknownPenalty * uncertaintyPenalty));

    return {
      endpointId,
      effectiveLatencyMs: hasUnknownComponents && knownCount === 0 ? null : Math.max(0, totalMs),
      totalUncertaintyMs: hasUnknownComponents
        ? Math.max(totalUncertaintyMs, 75)
        : totalUncertaintyMs,
      provenance,
      confidence,
      hasUnknownComponents,
      unknownComponents,
      staleComponents,
      activeObservations,
      deduplicated,
      breakdownMs,
    };
  }
}
