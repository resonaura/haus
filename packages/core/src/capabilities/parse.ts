/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '../record.js';
import {
  CAPABILITY_STATES,
  manifestRevision,
  type CapabilityEntry,
  type CapabilityManifest,
  type CapabilityProvider,
  type CapabilityState,
  type HubDescriptor,
} from './manifest.js';
import { CAPABILITY_SCHEMA, CAPABILITY_SCHEMA_VERSION } from './registry.js';

const MAX_ENTRIES = 1024;
const MAX_LIMITS = 64;
const idPattern = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/;
const keyPattern = /^[a-zA-Z][a-zA-Z0-9]{0,47}$/;
const states = new Set<string>(CAPABILITY_STATES);

function shortString(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

function parseNumbers(value: unknown): Record<string, number> | undefined {
  if (value === undefined) return {};
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length > MAX_LIMITS) return undefined;
  const out: Record<string, number> = {};
  for (const key of keys.sort()) {
    const item = value[key];
    if (!keyPattern.test(key) || typeof item !== 'number' || !Number.isSafeInteger(item))
      return undefined;
    out[key] = item;
  }
  return out;
}

function parseProvider(value: unknown): CapabilityProvider | undefined {
  if (!isRecord(value)) return undefined;
  const id = shortString(value.id, 128);
  if (!id || (value.kind !== 'cluster' && value.kind !== 'client')) return undefined;
  return { kind: value.kind, id };
}

function parseEntry(value: unknown): CapabilityEntry | undefined {
  if (!isRecord(value)) return undefined;
  const id = shortString(value.id, 64);
  if (!id || !idPattern.test(id) || typeof value.state !== 'string') return undefined;
  // A state from a newer schema is not understood: treat it as not usable instead of guessing.
  const state: CapabilityState = states.has(value.state)
    ? (value.state as CapabilityState)
    : 'unavailable';
  const out: { -readonly [K in keyof CapabilityEntry]: CapabilityEntry[K] } = { id, state };
  if (value.experimental === true) out.experimental = true;
  if (typeof value.version === 'number' && Number.isSafeInteger(value.version))
    out.version = value.version;
  if (value.provider !== undefined) {
    const provider = parseProvider(value.provider);
    if (!provider) return undefined;
    out.provider = provider;
  }
  if ((state === 'delegated' || state === 'client-assisted') && !out.provider) return undefined;
  if (value.limits !== undefined) {
    const limits = parseNumbers(value.limits);
    if (!limits) return undefined;
    if (Object.keys(limits).length > 0) out.limits = limits;
  }
  const reason = shortString(value.reason, 128);
  if (reason) out.reason = reason;
  return out;
}

function parseHub(value: unknown): HubDescriptor | undefined {
  if (!isRecord(value)) return undefined;
  const hubId = shortString(value.hubId, 128);
  const productModel = shortString(value.productModel, 64);
  const firmwareVersion = shortString(value.firmwareVersion, 64);
  const protocols = parseNumbers(value.protocols);
  if (
    !hubId ||
    !productModel ||
    !firmwareVersion ||
    !protocols ||
    typeof value.apiVersion !== 'number' ||
    !Number.isSafeInteger(value.apiVersion) ||
    value.apiVersion < 1
  )
    return undefined;
  const hub: { -readonly [K in keyof HubDescriptor]: HubDescriptor[K] } = {
    hubId,
    productModel,
    firmwareVersion,
    apiVersion: value.apiVersion,
    protocols,
  };
  const hardwareRevision = shortString(value.hardwareRevision, 64);
  if (hardwareRevision) hub.hardwareRevision = hardwareRevision;
  const minClientVersion = shortString(value.minClientVersion, 64);
  if (minClientVersion) hub.minClientVersion = minClientVersion;
  return hub;
}

export interface ParsedCapabilityManifest extends CapabilityManifest {
  /** False when the revision the Hub sent does not match the content (caching must not trust it). */
  readonly revisionMatches: boolean;
}

/**
 * Validate a manifest received from the network. Unknown capability ids are kept so a newer
 * Hub's manifest survives a round trip; unknown states become `unavailable`; duplicate ids,
 * malformed records and an unsupported schema reject the whole manifest.
 */
export function parseCapabilityManifest(value: unknown): ParsedCapabilityManifest | undefined {
  if (
    !isRecord(value) ||
    value.schema !== CAPABILITY_SCHEMA ||
    typeof value.schemaVersion !== 'number' ||
    !Number.isSafeInteger(value.schemaVersion) ||
    value.schemaVersion < 1 ||
    value.schemaVersion > CAPABILITY_SCHEMA_VERSION ||
    !Array.isArray(value.capabilities) ||
    value.capabilities.length > MAX_ENTRIES
  )
    return undefined;
  const revision = shortString(value.revision, 64);
  const hub = parseHub(value.hub);
  const limits = parseNumbers(value.limits);
  if (!revision || !hub || !limits) return undefined;
  const capabilities: CapabilityEntry[] = [];
  const seen = new Set<string>();
  for (const raw of value.capabilities) {
    const parsed = parseEntry(raw);
    if (!parsed || seen.has(parsed.id)) return undefined;
    seen.add(parsed.id);
    capabilities.push(parsed);
  }
  return {
    schema: CAPABILITY_SCHEMA,
    schemaVersion: value.schemaVersion,
    revision,
    hub,
    capabilities,
    limits,
    revisionMatches: manifestRevision(capabilities, limits) === revision,
  };
}
