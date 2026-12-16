/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  isCapabilityLocal,
  isCapabilityUsable,
  viewCapability,
  type CapabilityView,
} from './evaluate.js';
import type { CapabilityManifest } from './manifest.js';
import { parseCapabilityManifest } from './parse.js';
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
    if (!this.cache) return this.current;
    const cached = await this.cache.load();
    if (cached) {
      this.current = cached.manifest;
      this.etag = cached.etag;
    }
    return this.current;
  }

  /** Fetches the authenticated manifest; uses ETag so unchanged revisions return 304. */
  async refresh(force = false): Promise<CapabilityManifest | undefined> {
    const headers: Record<string, string> = {};
    if (!force && this.etag) headers['If-None-Match'] = this.etag;
    const response = await this.fetchManifest('/api/capabilities', headers);
    if (response.status === 304) return this.current;
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`capabilities_http_${response.status}`);
    }
    const parsed = parseCapabilityManifest(response.body);
    if (!parsed) throw new Error('invalid_capability_manifest');
    const changed = this.current?.revision !== parsed.revision;
    this.current = parsed;
    this.etag = response.etag ?? `"${parsed.revision}"`;
    await this.cache?.save({ manifest: parsed, etag: this.etag });
    if (changed) {
      for (const listener of this.listeners) listener(parsed);
    }
    return parsed;
  }

  /** Refreshes only if an identity handshake or live notice announced a different revision. */
  async syncRevision(
    announcedRevision: string | undefined,
  ): Promise<CapabilityManifest | undefined> {
    if (announcedRevision && this.current?.revision === announcedRevision) return this.current;
    return this.refresh(true);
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
