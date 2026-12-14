/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { canonical } from '../protocol/releases.js';
import { sha256 } from '../protocol/sha256.js';
import { hardwareLimit, type HubHardware } from './hardware.js';
import {
  CAPABILITY_REGISTRY,
  CAPABILITY_SCHEMA,
  CAPABILITY_SCHEMA_VERSION,
  type CapabilityDefinition,
  type CapabilityId,
} from './registry.js';

/**
 * Where a capability stands on one Hub (Phase 78 §49.3). The first five are reachable from the
 * Hub; the last three explain why a capability is absent so clients can hide it.
 */
export type CapabilityState =
  | 'available'
  | 'unavailable'
  | 'unconfigured'
  | 'delegated'
  | 'client-assisted'
  | 'not-compiled'
  | 'hardware-missing'
  | 'unsupported';

export const CAPABILITY_STATES: readonly CapabilityState[] = [
  'available',
  'unavailable',
  'unconfigured',
  'delegated',
  'client-assisted',
  'not-compiled',
  'hardware-missing',
  'unsupported',
];

/** States in which a request for the capability can be served now. */
export const USABLE_CAPABILITY_STATES: ReadonlySet<CapabilityState> = new Set([
  'available',
  'delegated',
  'client-assisted',
]);

export interface CapabilityProvider {
  /** `cluster`: another Hub serves it continuously. `client`: a connected app serves it. */
  readonly kind: 'cluster' | 'client';
  readonly id: string;
}

export interface CapabilityEntry {
  /** A registry id; newer Hubs may send ids this build does not know. */
  readonly id: string;
  readonly state: CapabilityState;
  readonly experimental?: boolean;
  readonly version?: number;
  readonly provider?: CapabilityProvider;
  readonly limits?: Readonly<Record<string, number>>;
  readonly reason?: string;
}

export interface HubDescriptor {
  readonly hubId: string;
  /** Marketing label only; clients must not derive features from it. */
  readonly productModel: string;
  readonly hardwareRevision?: string;
  readonly firmwareVersion: string;
  readonly apiVersion: number;
  /** Wire protocol versions such as `{ live: 1, sync: 1, pairing: 1 }`. */
  readonly protocols: Readonly<Record<string, number>>;
  readonly minClientVersion?: string;
}

export interface CapabilityManifest {
  readonly schema: typeof CAPABILITY_SCHEMA;
  readonly schemaVersion: number;
  /** Change marker over capabilities and limits; not an integrity or trust mechanism. */
  readonly revision: string;
  readonly hub: HubDescriptor;
  readonly capabilities: readonly CapabilityEntry[];
  /** Effective resource limits, for example `maxDevices` or `maxRules`. */
  readonly limits: Readonly<Record<string, number>>;
}

export interface CapabilityRuntimeReport {
  readonly state: 'available' | 'unavailable' | 'unconfigured' | 'not-compiled' | 'client-assisted';
  readonly reason?: string;
  readonly version?: number;
  readonly experimental?: boolean;
  readonly limits?: Readonly<Record<string, number>>;
  readonly provider?: CapabilityProvider;
}

export interface CapabilityManifestInput {
  readonly hub: HubDescriptor;
  readonly hardware: HubHardware;
  /** What the running Hub reports; a capability without a report is `not-compiled`. */
  readonly runtime: Partial<Record<CapabilityId, CapabilityRuntimeReport>>;
  /** Capabilities other cluster Hubs serve for this one (authenticated cluster state only). */
  readonly delegated?: Partial<Record<CapabilityId, CapabilityProvider>>;
  readonly limits?: Readonly<Record<string, number>>;
}

function cleanRecord(
  record: Readonly<Record<string, number>> | undefined,
): Record<string, number> | undefined {
  if (!record) return undefined;
  const out: Record<string, number> = {};
  for (const key of Object.keys(record).sort()) {
    const value = record[key];
    if (Number.isSafeInteger(value)) out[key] = value as number;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function entry(
  id: string,
  state: CapabilityState,
  extra: Omit<CapabilityEntry, 'id' | 'state'> = {},
): CapabilityEntry {
  const out: { -readonly [K in keyof CapabilityEntry]: CapabilityEntry[K] } = { id, state };
  if (extra.experimental) out.experimental = true;
  if (extra.version !== undefined && Number.isSafeInteger(extra.version))
    out.version = extra.version;
  if (extra.provider) out.provider = { kind: extra.provider.kind, id: extra.provider.id };
  const limits = cleanRecord(extra.limits);
  if (limits) out.limits = limits;
  if (extra.reason) out.reason = extra.reason;
  return out;
}

/** Order registry entries so every capability follows the ones it requires. */
function dependencyOrder(): CapabilityDefinition[] {
  const ordered: CapabilityDefinition[] = [];
  const placed = new Set<string>();
  const lookup = new Map(CAPABILITY_REGISTRY.map((d) => [d.id, d]));
  const place = (definition: CapabilityDefinition): void => {
    if (placed.has(definition.id)) return;
    placed.add(definition.id);
    for (const dependency of definition.requires) {
      const required = lookup.get(dependency);
      if (required) place(required);
    }
    ordered.push(definition);
  };
  for (const definition of CAPABILITY_REGISTRY) place(definition);
  return ordered;
}

const ORDER = dependencyOrder();

export function manifestRevision(
  capabilities: readonly CapabilityEntry[],
  limits: Readonly<Record<string, number>>,
): string {
  const body = canonical({
    schemaVersion: CAPABILITY_SCHEMA_VERSION,
    capabilities: capabilities.map((c) => ({ ...c })),
    limits: { ...limits },
  });
  return sha256(body).slice(0, 32);
}

/**
 * Derive this Hub's manifest from hardware facts and runtime reports. Hardware decides what can
 * ever run; runtime reports decide what runs now; a capability whose requirements are unusable
 * is downgraded to `unavailable`; cluster delegation fills gaps the Hub cannot serve itself.
 */
export function buildCapabilityManifest(input: CapabilityManifestInput): CapabilityManifest {
  const states = new Map<string, CapabilityEntry>();
  for (const definition of ORDER) {
    const id = definition.id;
    const delegated = input.delegated?.[id];
    const limit = hardwareLimit(definition, input.hardware);
    const report = input.runtime[id];
    let result: CapabilityEntry;
    if (limit) {
      result = delegated
        ? entry(id, 'delegated', { provider: delegated })
        : entry(id, limit.state, { reason: limit.reason });
    } else if (!report || report.state === 'not-compiled') {
      result = delegated
        ? entry(id, 'delegated', { provider: delegated })
        : entry(id, 'not-compiled', { reason: report?.reason });
    } else {
      result = entry(id, report.state, report);
    }
    if (result.state === 'available' || result.state === 'client-assisted') {
      const missing = definition.requires.find(
        (dependency) =>
          !USABLE_CAPABILITY_STATES.has(states.get(dependency)?.state ?? 'unsupported'),
      );
      if (missing) {
        // A permanently absent requirement makes the dependant permanently absent too, so
        // clients hide it instead of offering a retry.
        const blocked = states.get(missing)?.state;
        const permanent =
          blocked === 'hardware-missing' || blocked === 'unsupported' || blocked === 'not-compiled'
            ? blocked
            : 'unavailable';
        result = delegated
          ? entry(id, 'delegated', { provider: delegated })
          : entry(id, permanent, { ...result, reason: `requires:${missing}` });
      }
    }
    if (result.state === 'unavailable' && delegated && !limit)
      result = entry(id, 'delegated', { provider: delegated, reason: result.reason });
    states.set(id, result);
  }
  const capabilities = CAPABILITY_REGISTRY.map((d) => states.get(d.id) as CapabilityEntry);
  const limits = cleanRecord(input.limits) ?? {};
  return {
    schema: CAPABILITY_SCHEMA,
    schemaVersion: CAPABILITY_SCHEMA_VERSION,
    revision: manifestRevision(capabilities, limits),
    hub: input.hub,
    capabilities,
    limits,
  };
}
