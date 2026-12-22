/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ListenReport, ListenRequest, Sighting } from '@haus/core/assist';
import type { ScanResult } from '@dawidzawada/bonjour-zeroconf';

/** The part of a Bonjour browser that listening needs. */
export interface ServiceBrowser {
  scanFor(
    seconds: number,
    type: string,
    domain: string,
    options?: { readonly addressResolveTimeout?: number },
  ): Promise<readonly ScanResult[]>;
  stop(): void;
}

export interface ListenLimits {
  /** Service types that the system lets the app look for, or all when it does not ask. */
  readonly allowed?: ReadonlySet<string>;
  /** Searches that the system runs at one time. */
  readonly atOnce: number;
}

/** A device answers a search in a fraction of this, and its address takes the rest. */
const SEARCH_MS = 700;
const RESOLVE_MS = 500;

/**
 * Searches that the types get, in the order of the request. What does not fit into the time is
 * left out and not reported as covered, so the hub knows that nobody listened for it.
 */
export function planSearches(
  request: ListenRequest,
  { allowed, atOnce }: ListenLimits,
): readonly (readonly string[])[] {
  const types = request.serviceTypes.filter((type) => !allowed || allowed.has(type));
  const rounds = Math.max(1, Math.floor(request.listenMs / SEARCH_MS));
  const plan: string[][] = [];
  for (let round = 0; round < rounds; round++) {
    const next = types.slice(round * atOnce, (round + 1) * atOnce);
    if (next.length > 0) plan.push(next);
  }
  return plan;
}

function sightingOf(serviceType: string, found: ScanResult): Sighting | undefined {
  const addresses = [found.ipv4, found.ipv6].filter(
    (address): address is string => Boolean(address) && !address?.includes('%'),
  );
  if (!found.port || addresses.length === 0) return undefined;
  // The system does not pass on the text of an announcement. The hub asks the device for it.
  return { serviceType, name: found.name, addresses, port: found.port, text: {} };
}

/** Listens for announcements with the Bonjour of the system. */
export async function listenOnNetwork(
  request: ListenRequest,
  signal: AbortSignal,
  limits: ListenLimits,
  open: (id: string) => ServiceBrowser,
): Promise<ListenReport> {
  const sightings: Sighting[] = [];
  const covered: string[] = [];
  for (const round of planSearches(request, limits)) {
    signal.throwIfAborted();
    const browsers = round.map((type) => ({ type, browser: open(`assist-${type}`) }));
    const stop = () => browsers.forEach(({ browser }) => browser.stop());
    signal.addEventListener('abort', stop, { once: true });
    try {
      const results = await Promise.allSettled(
        browsers.map(({ type, browser }) =>
          browser.scanFor(SEARCH_MS / 1_000, type, 'local', { addressResolveTimeout: RESOLVE_MS }),
        ),
      );
      results.forEach((result, index) => {
        const type = round[index];
        if (result.status !== 'fulfilled' || !type) return;
        covered.push(type);
        for (const found of result.value) {
          const sighting = sightingOf(type, found);
          if (sighting) sightings.push(sighting);
        }
      });
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
    }
  }
  signal.throwIfAborted();
  return { sightings, covered };
}
