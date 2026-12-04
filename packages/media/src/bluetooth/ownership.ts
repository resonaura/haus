/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  normalizeBluetoothAddress,
  type BluetoothAdapterDescriptor,
  type BluetoothOwnershipLease,
} from '@haus/core/media';

export interface BluetoothOwnershipAcquireResult {
  readonly granted: boolean;
  readonly lease?: BluetoothOwnershipLease;
  readonly conflictOwner?: BluetoothOwnershipLease;
  readonly reason: string;
}

/**
 * Single-owner distributed Bluetooth connection & adapter capacity coordinator.
 * Prevents multiple Haus Hubs from fighting to pair/connect/reconnect to the same Bluetooth speaker,
 * coordinates multiple concurrent Bluetooth streams across adapters/Hubs, and requires explicit
 * user transfer or lease expiry before reassigning an active speaker.
 */
export class DistributedBluetoothOwnershipCoordinator {
  private readonly leases = new Map<string, BluetoothOwnershipLease>();
  private readonly adapters = new Map<string, BluetoothAdapterDescriptor>();
  private readonly activeStreamsByAdapter = new Map<string, Set<string>>();

  constructor(private readonly defaultLeaseTtlMs = 60_000) {}

  registerAdapter(adapter: BluetoothAdapterDescriptor): void {
    const key = `${adapter.hubId}:${adapter.adapterId}`;
    this.adapters.set(key, adapter);
    if (!this.activeStreamsByAdapter.has(key)) {
      this.activeStreamsByAdapter.set(key, new Set());
    }
  }

  removeHubAdapters(hubId: string): void {
    for (const key of this.adapters.keys()) {
      if (key.startsWith(`${hubId}:`)) {
        this.adapters.delete(key);
        this.activeStreamsByAdapter.delete(key);
      }
    }
    for (const [addr, lease] of this.leases.entries()) {
      if (lease.ownerHubId === hubId) this.leases.delete(addr);
    }
  }

  listAdapters(): readonly BluetoothAdapterDescriptor[] {
    return [...this.adapters.values()].map((a) => {
      const key = `${a.hubId}:${a.adapterId}`;
      return {
        ...a,
        activeStreamCount: this.activeStreamsByAdapter.get(key)?.size ?? 0,
      };
    });
  }

  listLeases(nowMs = Date.now()): readonly BluetoothOwnershipLease[] {
    this.pruneExpired(nowMs);
    return [...this.leases.values()];
  }

  getOwner(deviceAddress: string, nowMs = Date.now()): BluetoothOwnershipLease | undefined {
    this.pruneExpired(nowMs);
    return this.leases.get(normalizeBluetoothAddress(deviceAddress));
  }

  /**
   * Acquires or renews single-Hub ownership of a Bluetooth device address.
   * Refuses silent hijacking of another Hub's active lease unless `explicitUserTransfer` is true.
   */
  acquireOwnership(input: {
    readonly deviceAddress: string;
    readonly hubId: string;
    readonly adapterId: string;
    readonly reason: string;
    readonly ttlMs?: number;
    readonly explicitUserTransfer?: boolean;
    readonly nowMs?: number;
  }): BluetoothOwnershipAcquireResult {
    const nowMs = input.nowMs ?? Date.now();
    this.pruneExpired(nowMs);
    const addr = normalizeBluetoothAddress(input.deviceAddress);
    const existing = this.leases.get(addr);

    if (
      existing &&
      (existing.ownerHubId !== input.hubId || existing.ownerAdapterId !== input.adapterId) &&
      !input.explicitUserTransfer
    ) {
      return {
        granted: false,
        conflictOwner: existing,
        reason: `bluetooth_device_owned_by:${existing.ownerHubId}:${existing.ownerAdapterId}`,
      };
    }

    const adapterKey = `${input.hubId}:${input.adapterId}`;
    const adapter = this.adapters.get(adapterKey);
    const streams = this.activeStreamsByAdapter.get(adapterKey) ?? new Set<string>();
    if (
      adapter &&
      !streams.has(addr) &&
      streams.size >= Math.max(1, adapter.maxConcurrentStreams)
    ) {
      return {
        granted: false,
        reason: `adapter_stream_capacity_reached:${adapterKey}`,
      };
    }

    // Release previous adapter stream slot on explicit transfer
    if (existing && input.explicitUserTransfer) {
      const prevKey = `${existing.ownerHubId}:${existing.ownerAdapterId}`;
      this.activeStreamsByAdapter.get(prevKey)?.delete(addr);
    }

    const lease: BluetoothOwnershipLease = {
      deviceAddress: addr,
      ownerHubId: input.hubId,
      ownerAdapterId: input.adapterId,
      leaseEpoch: (existing?.leaseEpoch ?? 0) + 1,
      acquiredAtMs: nowMs,
      expiresAtMs: nowMs + Math.max(5_000, input.ttlMs ?? this.defaultLeaseTtlMs),
      reason: input.reason,
    };
    this.leases.set(addr, lease);
    streams.add(addr);
    this.activeStreamsByAdapter.set(adapterKey, streams);

    return {
      granted: true,
      lease,
      reason:
        existing && input.explicitUserTransfer ? 'ownership_transferred' : 'ownership_acquired',
    };
  }

  releaseOwnership(deviceAddress: string, hubId: string): boolean {
    const addr = normalizeBluetoothAddress(deviceAddress);
    const existing = this.leases.get(addr);
    if (!existing || existing.ownerHubId !== hubId) return false;
    this.leases.delete(addr);
    this.activeStreamsByAdapter
      .get(`${existing.ownerHubId}:${existing.ownerAdapterId}`)
      ?.delete(addr);
    return true;
  }

  /**
   * Applies an authenticated cluster peer Hub's Bluetooth lease claim or transfer.
   * Refuses non-transfer claims that conflict with an active local/different Hub lease
   * or carry a stale `leaseEpoch`.
   */
  applyPeerLeaseClaim(input: {
    readonly lease: BluetoothOwnershipLease;
    readonly explicitUserTransfer?: boolean;
    readonly nowMs?: number;
  }): BluetoothOwnershipAcquireResult {
    const nowMs = input.nowMs ?? Date.now();
    this.pruneExpired(nowMs);
    const addr = normalizeBluetoothAddress(input.lease.deviceAddress);
    const existing = this.leases.get(addr);
    if (existing) {
      if (input.lease.leaseEpoch < existing.leaseEpoch) {
        return {
          granted: false,
          conflictOwner: existing,
          reason: `stale_bluetooth_lease_epoch:${existing.leaseEpoch}`,
        };
      }
      if (existing.ownerHubId !== input.lease.ownerHubId && !input.explicitUserTransfer) {
        return {
          granted: false,
          conflictOwner: existing,
          reason: `bluetooth_device_owned_by:${existing.ownerHubId}:${existing.ownerAdapterId}`,
        };
      }
      const prevKey = `${existing.ownerHubId}:${existing.ownerAdapterId}`;
      this.activeStreamsByAdapter.get(prevKey)?.delete(addr);
    }
    const normalized: BluetoothOwnershipLease = { ...input.lease, deviceAddress: addr };
    this.leases.set(addr, normalized);
    const nextKey = `${normalized.ownerHubId}:${normalized.ownerAdapterId}`;
    const set = this.activeStreamsByAdapter.get(nextKey) ?? new Set<string>();
    set.add(addr);
    this.activeStreamsByAdapter.set(nextKey, set);
    return {
      granted: true,
      lease: normalized,
      reason:
        existing && input.explicitUserTransfer ? 'peer_ownership_transferred' : 'peer_lease_synced',
    };
  }

  /**
   * Selects the best available adapter across the cluster for a Bluetooth speaker,
   * preferring its current owner (if healthy) or an adapter with free stream capacity.
   */
  selectAdapterForDevice(
    deviceAddress: string,
    preferredHubId?: string,
    nowMs = Date.now(),
  ): BluetoothAdapterDescriptor | undefined {
    this.pruneExpired(nowMs);
    const addr = normalizeBluetoothAddress(deviceAddress);
    const current = this.leases.get(addr);
    if (current) {
      const ownerAdapter = this.adapters.get(`${current.ownerHubId}:${current.ownerAdapterId}`);
      if (ownerAdapter && ownerAdapter.powered) return ownerAdapter;
    }

    const candidates = this.listAdapters().filter(
      (a) => a.powered && a.supportsA2dpSource && a.activeStreamCount < a.maxConcurrentStreams,
    );
    if (candidates.length === 0) return undefined;

    candidates.sort((a, b) => {
      const aPref = a.hubId === preferredHubId ? 0 : 1;
      const bPref = b.hubId === preferredHubId ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      if (a.activeStreamCount !== b.activeStreamCount) {
        return a.activeStreamCount - b.activeStreamCount;
      }
      return `${a.hubId}:${a.adapterId}`.localeCompare(`${b.hubId}:${b.adapterId}`);
    });
    return candidates[0];
  }

  private pruneExpired(nowMs: number): void {
    for (const [addr, lease] of this.leases.entries()) {
      if (lease.expiresAtMs <= nowMs) {
        this.leases.delete(addr);
        this.activeStreamsByAdapter
          .get(`${lease.ownerHubId}:${lease.ownerAdapterId}`)
          ?.delete(addr);
      }
    }
  }
}
