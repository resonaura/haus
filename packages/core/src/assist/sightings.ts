/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The work `discovery.lan`: a hub that runs in a container or on another segment does not hear the
 * announcements of devices, and a phone in the same room does. What a helper reports is a claim.
 * The hub takes only services that it asked for, at addresses inside a home, and rebuilds every
 * field, so nothing else comes in with it.
 */

import type { DiscoveryAdvertisementInput } from '../commissioning/discovery-types.js';
import { isPrivateIpv4, isUniqueLocalIpv6, sanitizeServiceName } from '../pairing/discovery.js';
import { isRecord } from '../record.js';
import { DEVICE_SERVICE_TYPES } from './service-types.js';

const MAX_TYPES = 200;
const MAX_SIGHTINGS = 256;
const MAX_ADDRESSES = 8;
const MAX_TEXT_ENTRIES = 32;
const TYPE = /^_[a-z0-9-]{1,63}\._(?:tcp|udp)$/;
/** How long the hub believes a helper. Shorter than its own observations. */
const SIGHTING_TTL_MS = 120_000;

export interface ListenRequest {
  /** Service types without the domain, such as `_hue._tcp`. */
  readonly serviceTypes: readonly string[];
  readonly listenMs: number;
}

export interface Sighting {
  readonly serviceType: string;
  readonly name: string;
  readonly addresses: readonly string[];
  readonly port: number;
  readonly text: Readonly<Record<string, string>>;
}

export interface ListenReport {
  readonly sightings: readonly Sighting[];
  /** The types that the device could listen for. iOS allows only those that the app declares. */
  readonly covered: readonly string[];
}

/** `_hue._tcp.local.` as `_hue._tcp`, or nothing when it is not a service type. */
export function plainServiceType(value: string): string | undefined {
  const type = value
    .trim()
    .toLowerCase()
    .replace(/\.?local\.?$/, '')
    .replace(/\.$/, '');
  return TYPE.test(type) ? type : undefined;
}

/** What to listen for, from the matchers of the catalog. The first ones matter most. */
export function listenRequest(serviceTypes: Iterable<string>, listenMs: number): ListenRequest {
  const types = new Set<string>();
  for (const raw of serviceTypes) {
    const type = plainServiceType(raw);
    if (type && types.size < MAX_TYPES) types.add(type);
  }
  return { serviceTypes: [...types], listenMs: Math.max(500, Math.min(listenMs, 5_000)) };
}

/**
 * The order in which a helper should listen when it has no time for all: what nobody has listened
 * for yet, or longest ago, and the common services first among those.
 */
export function listeningOrder(
  serviceTypes: Iterable<string>,
  heardAt: ReadonlyMap<string, number>,
): string[] {
  const common = new Map(DEVICE_SERVICE_TYPES.map((type, index) => [type, index]));
  const place = (type: string) => common.get(type) ?? common.size;
  return listenRequest(serviceTypes, 0)
    .serviceTypes.map((type) => ({ type, at: heardAt.get(type) ?? 0 }))
    .sort((a, b) => a.at - b.at || place(a.type) - place(b.type))
    .map(({ type }) => type);
}

export function parseListenRequest(value: unknown): ListenRequest | undefined {
  if (!isRecord(value) || !Array.isArray(value.serviceTypes)) return undefined;
  if (typeof value.listenMs !== 'number' || !Number.isFinite(value.listenMs)) return undefined;
  const types = value.serviceTypes.filter((type): type is string => typeof type === 'string');
  return listenRequest(types, value.listenMs);
}

/** An address of a device in a home. The hub itself is not one: a helper cannot point back at it. */
function homeAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 45) return false;
  if (value.startsWith('127.') || value === '::1') return false;
  return isPrivateIpv4(value) || isUniqueLocalIpv6(value);
}

function parseText(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return {};
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > MAX_TEXT_ENTRIES) return undefined;
  const text: Record<string, string> = {};
  for (const [key, item] of entries) {
    if (typeof item !== 'string' || !/^[\x20-\x3c\x3e-\x7e]{1,64}$/.test(key)) return undefined;
    if (key === '__proto__' || item.length > 256) return undefined;
    text[key] = item;
  }
  return text;
}

function parseSighting(value: unknown, asked: ReadonlySet<string>): Sighting | undefined {
  if (!isRecord(value)) return undefined;
  const { serviceType, name, addresses, port, text: rawText } = value;
  if (typeof serviceType !== 'string' || !asked.has(serviceType)) return undefined;
  const cleanName = typeof name === 'string' ? sanitizeServiceName(name) : '';
  if (!cleanName) return undefined;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535)
    return undefined;
  if (
    !Array.isArray(addresses) ||
    addresses.length === 0 ||
    addresses.length > MAX_ADDRESSES ||
    !addresses.every(homeAddress)
  )
    return undefined;
  const text = parseText(rawText);
  return text && { serviceType, name: cleanName, addresses: [...addresses], port, text };
}

/** A report that answers `request`, or nothing when any part of it is not what was asked for. */
export function parseListenReport(
  value: unknown,
  request: ListenRequest,
): ListenReport | undefined {
  if (!isRecord(value) || !Array.isArray(value.sightings) || !Array.isArray(value.covered))
    return undefined;
  if (value.sightings.length > MAX_SIGHTINGS || value.covered.length > MAX_TYPES) return undefined;
  const asked = new Set(request.serviceTypes);
  const covered: string[] = [];
  for (const type of value.covered) {
    if (typeof type !== 'string' || !asked.has(type)) return undefined;
    covered.push(type);
  }
  const sightings: Sighting[] = [];
  for (const raw of value.sightings) {
    const sighting = parseSighting(raw, asked);
    if (!sighting) return undefined;
    sightings.push(sighting);
  }
  return { sightings, covered };
}

/** What the hub learns from it, in the form of its own observations and marked as a report. */
export function sightingAdvertisement(
  sighting: Sighting,
  reportedBy: string,
): DiscoveryAdvertisementInput {
  const serviceType = `${sighting.serviceType}.local.`;
  return {
    protocol: 'zeroconf',
    name: sighting.name,
    host: sighting.addresses[0],
    addresses: sighting.addresses,
    port: sighting.port,
    ttlMs: SIGHTING_TTL_MS,
    reportedBy,
    details: {
      ...sighting.text,
      serviceType,
      instanceFqdn: `${sighting.name}.${serviceType}`,
      addressSource: 'resolved',
      rawTxt: { ...sighting.text },
    },
  };
}
