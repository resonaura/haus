/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { DiscoveryKind } from '../integrations/schema.js';
import type { HausNetworkScheduler } from './scheduler.js';

export interface DiscoveredDeviceEndpoint {
  readonly id: string;
  readonly integrationId: string;
  readonly protocol: DiscoveryKind;
  readonly address: string;
  readonly port?: number;
  readonly host?: string;
  readonly ipv6ScopeId?: string;
  readonly txt?: Readonly<Record<string, string>>;
  readonly firstSeenAtMs: number;
  readonly lastSeenAtMs: number;
  readonly expiresAtMs: number;
  readonly stale: boolean;
}

export interface DiscoveryStats {
  readonly cachedEndpoints: number;
  readonly passiveEvents: number;
  readonly activeScansExecuted: number;
  readonly suppressedDuplicateScans: number;
  readonly addressUpdatesDetected: number;
}

export class UnifiedDiscoveryCoordinator {
  private readonly now: () => number;
  private readonly minActiveScanCooldownMs: number;
  private readonly defaultRecordTtlMs: number;
  private readonly records = new Map<string, DiscoveredDeviceEndpoint>();
  private readonly lastActiveScanByProtocol = new Map<string, number>();

  private readonly stats = {
    passiveEvents: 0,
    activeScansExecuted: 0,
    suppressedDuplicateScans: 0,
    addressUpdatesDetected: 0,
  };

  constructor(options?: {
    now?: () => number;
    minActiveScanCooldownMs?: number;
    defaultRecordTtlMs?: number;
  }) {
    this.now = options?.now ?? (() => Date.now());
    this.minActiveScanCooldownMs = Math.max(1_000, options?.minActiveScanCooldownMs ?? 15_000);
    this.defaultRecordTtlMs = Math.max(5_000, options?.defaultRecordTtlMs ?? 300_000);
  }

  /** Called by shared mDNS / SSDP / UDP passive listeners. Never duplicates sockets across integrations. */
  ingestPassiveAnnouncement(input: {
    id: string;
    integrationId: string;
    protocol: DiscoveryKind;
    address: string;
    port?: number;
    host?: string;
    ipv6ScopeId?: string;
    txt?: Readonly<Record<string, string>>;
    ttlMs?: number;
  }): { readonly changedAddress: boolean; readonly record: DiscoveredDeviceEndpoint } {
    const nowMs = this.now();
    this.stats.passiveEvents += 1;
    const prev = this.records.get(input.id);
    const changedAddress = Boolean(
      prev && (prev.address !== input.address || prev.port !== input.port),
    );
    if (changedAddress) this.stats.addressUpdatesDetected += 1;

    const record: DiscoveredDeviceEndpoint = {
      id: input.id,
      integrationId: input.integrationId,
      protocol: input.protocol,
      address: input.address,
      port: input.port,
      host: input.host,
      ipv6ScopeId: input.ipv6ScopeId,
      txt: input.txt,
      firstSeenAtMs: prev?.firstSeenAtMs ?? nowMs,
      lastSeenAtMs: nowMs,
      expiresAtMs: nowMs + (input.ttlMs ?? this.defaultRecordTtlMs),
      stale: false,
    };
    this.records.set(input.id, record);
    return { changedAddress, record };
  }

  markNetworkChanged(): void {
    for (const [id, rec] of this.records.entries()) {
      this.records.set(id, { ...rec, stale: true });
    }
    this.lastActiveScanByProtocol.clear();
  }

  /**
   * Executes a single coordinated active scan (rate-limited + single-flight across callers/integrations).
   */
  async requestActiveScan(
    scheduler: HausNetworkScheduler,
    protocol: DiscoveryKind,
    integrationId: string,
    scanner: (signal: AbortSignal) => Promise<number>,
    force = false,
  ): Promise<{ readonly executed: boolean; readonly discoveredCount: number }> {
    const nowMs = this.now();
    const last = this.lastActiveScanByProtocol.get(protocol);
    if (!force && last !== undefined && nowMs - last < this.minActiveScanCooldownMs) {
      this.stats.suppressedDuplicateScans += 1;
      return { executed: false, discoveredCount: this.getRecordsByProtocol(protocol).length };
    }

    const count = await scheduler.enqueue<number>({
      id: `disc:${protocol}:${nowMs}`,
      kind: 'discovery',
      lane: 'discovery',
      priority: 7,
      integrationId,
      coalesceKey: `discovery:${protocol}`,
      createdAtMs: nowMs,
      run: async (signal) => {
        this.lastActiveScanByProtocol.set(protocol, this.now());
        this.stats.activeScansExecuted += 1;
        return scanner(signal);
      },
    });
    return { executed: true, discoveredCount: count };
  }

  getRecordsByProtocol(protocol: DiscoveryKind): readonly DiscoveredDeviceEndpoint[] {
    const nowMs = this.now();
    const out: DiscoveredDeviceEndpoint[] = [];
    for (const rec of this.records.values()) {
      if (rec.protocol === protocol) {
        out.push(nowMs > rec.expiresAtMs ? { ...rec, stale: true } : rec);
      }
    }
    return out;
  }

  getRecord(id: string): DiscoveredDeviceEndpoint | undefined {
    const rec = this.records.get(id);
    if (!rec) return undefined;
    return this.now() > rec.expiresAtMs ? { ...rec, stale: true } : rec;
  }

  getStats(): DiscoveryStats {
    return {
      ...this.stats,
      cachedEndpoints: this.records.size,
    };
  }
}
