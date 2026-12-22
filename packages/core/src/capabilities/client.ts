/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  isCapabilityLocal,
  isCapabilityUsable,
  viewCapability,
  type CapabilityView,
} from './evaluate.js';
import type { CapabilityManifest } from './manifest.js';
import { parseCapabilityManifest } from './parse.js';
import type { KeyValuePersistence } from '../sync/store.js';
import type { CapabilityId } from './registry.js';

export interface CapabilityFetchResponse {
  readonly status: number;
  readonly etag?: string;
  readonly body?: unknown;
}

export type CapabilityFetcher = (
  path: string,
  headers: Readonly<Record<string, string>>,
) => Promise<CapabilityFetchResponse>;

export interface CapabilityCacheStore {
  load(): Promise<{ readonly manifest: CapabilityManifest; readonly etag?: string } | undefined>;
  save(entry: { readonly manifest: CapabilityManifest; readonly etag?: string }): Promise<void>;
}

/**
 * Shared client-side capability negotiator for Mobile, Desktop and Web (§17 / §50).
 * Fetches authenticated `GET /api/capabilities` with ETag / HTTP 304 support, refreshes on
 * startup, pairing, reconnect, firmware/cluster change, and live `capabilities` events, and
 * ensures clients never poll or issue requests to unsupported endpoints.
 */
export class CapabilityNegotiator {
  private generation = 0;
  private current?: CapabilityManifest;
  private etag?: string;
  private readonly listeners = new Set<(manifest: CapabilityManifest) => void>();

  constructor(
    private readonly fetchManifest: CapabilityFetcher,
    private readonly cache?: CapabilityCacheStore,
  ) {}

  get manifest(): CapabilityManifest | undefined {
    return this.current;
  }

  get revision(): string | undefined {
    return this.current?.revision;
  }

  async restore(): Promise<CapabilityManifest | undefined> {
    const generation = this.generation;
    if (!this.cache || this.current) return this.current;
    const cached = await this.cache.load();
    if (cached && generation === this.generation && !this.current) {
      this.current = cached.manifest;
      this.etag = cached.etag;
      this.announce(cached.manifest);
    }
    return this.current;
  }

  /** Fetches the authenticated manifest; uses ETag so unchanged revisions return 304. */
  async refresh(force = false): Promise<CapabilityManifest | undefined> {
    const generation = ++this.generation;
    const headers: Record<string, string> = {};
    if (!force && this.etag) headers['If-None-Match'] = this.etag;
    const response = await this.fetchManifest('/api/capabilities', headers);
    if (generation !== this.generation || response.status === 304) return this.current;
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`capabilities_http_${response.status}`);
    }
    const parsed = parseCapabilityManifest(response.body);
    if (!parsed) throw new Error('invalid_capability_manifest');
    const changed = this.current?.revision !== parsed.revision;
    this.current = parsed;
    this.etag = response.etag ?? `"${parsed.revision}"`;
    await this.cache?.save({ manifest: parsed, etag: this.etag });
    if (changed && generation === this.generation) this.announce(parsed);
    return parsed;
  }

  private announce(manifest: CapabilityManifest): void {
    for (const listener of this.listeners) listener(manifest);
  }

  /** Refreshes only if an identity handshake or live notice announced a different revision. */
  async syncRevision(
    announcedRevision: string | undefined,
  ): Promise<CapabilityManifest | undefined> {
    if (announcedRevision && this.current?.revision === announcedRevision) return this.current;
    return this.refresh(true);
  }

  reset(): void {
    ++this.generation;
    this.current = undefined;
    this.invalidate();
  }

  invalidate(): void {
    this.etag = undefined;
  }

  view(id: CapabilityId): CapabilityView {
    return viewCapability(this.current, id);
  }

  canUse(id: CapabilityId): boolean {
    return isCapabilityUsable(this.current, id);
  }

  isLocal(id: CapabilityId): boolean {
    return isCapabilityLocal(this.current, id);
  }

  subscribe(listener: (manifest: CapabilityManifest) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** Durable CapabilityCacheStore backed by any KeyValuePersistence adapter. */
export function createKvCapabilityCache(
  kv: KeyValuePersistence,
  key = 'haus.capabilities.v1',
): CapabilityCacheStore {
  return {
    async load() {
      const raw = await kv.getItem(key);
      if (!raw) return undefined;
      try {
        const parsed = JSON.parse(raw) as { manifest?: unknown; etag?: unknown };
        const manifest = parseCapabilityManifest(parsed.manifest);
        if (!manifest) return undefined;
        return {
          manifest,
          ...(typeof parsed.etag === 'string' && parsed.etag ? { etag: parsed.etag } : {}),
        };
      } catch {
        return undefined;
      }
    },
    async save(entry) {
      await kv.setItem(key, JSON.stringify({ manifest: entry.manifest, etag: entry.etag }));
    },
  };
}
