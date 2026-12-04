/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  normalizeBluetoothAddress,
  type BluetoothAvrcpTrack,
  type BluetoothReceiverState,
} from '@haus/core/media';

export interface HubBluetoothReceiverHost {
  setDiscoverable(adapterId: string, enabled: boolean, timeoutSec: number): Promise<boolean>;
  startMediaRouteForBluetoothSource(input: {
    readonly sourceAddress: string;
    readonly sourceName: string;
    readonly targetDeviceIds: readonly string[];
  }): Promise<{ readonly routeId: string }>;
  stopMediaRoute(routeId: string): Promise<void>;
  ingestPcm(
    routeId: string,
    interleavedFloat32: Float32Array,
    sampleRate: number,
    channels: number,
    ptsUs: number,
  ): Promise<void>;
}

/**
 * Production Hub Bluetooth A2DP sink receiver.
 * Accepts authorized incoming Bluetooth audio (e.g. phone/laptop streaming to a Haus Hub)
 * and routes PCM directly into the production Haus media graph (`MediaService`) with:
 *   - Discoverable mode OFF by default (time-limited explicit pairing window only).
 *   - Trusted-device access control.
 *   - Feedback-loop prevention (never routes incoming BT audio back to the source device).
 *   - Clean AVRCP metadata & transport state tracking.
 */
export class HubBluetoothAudioReceiver {
  private enabled = false;
  private adapterId: string;
  private discoverable = false;
  private discoverableExpiresAtMs?: number;
  private acceptOnlyTrusted = true;
  private readonly trustedAddresses = new Set<string>();
  private connectedSourceAddress?: string;
  private connectedSourceName?: string;
  private activeRouteId?: string;
  private activeTargetDeviceIds: string[] = [];
  private avrcpTrack?: BluetoothAvrcpTrack;
  private discoverableTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly hubId: string,
    adapterId: string,
    private readonly host: HubBluetoothReceiverHost,
  ) {
    this.adapterId = adapterId;
  }

  state(nowMs = Date.now()): BluetoothReceiverState {
    if (
      this.discoverable &&
      this.discoverableExpiresAtMs &&
      nowMs >= this.discoverableExpiresAtMs
    ) {
      this.discoverable = false;
      this.discoverableExpiresAtMs = undefined;
    }
    return {
      enabled: this.enabled,
      hubId: this.hubId,
      adapterId: this.adapterId,
      discoverable: this.discoverable,
      discoverableExpiresAtMs: this.discoverableExpiresAtMs,
      acceptOnlyTrusted: this.acceptOnlyTrusted,
      connectedSourceAddress: this.connectedSourceAddress,
      connectedSourceName: this.connectedSourceName,
      activeRouteId: this.activeRouteId,
      activeTargetDeviceIds: [...this.activeTargetDeviceIds],
      avrcpTrack: this.avrcpTrack,
      feedbackGuardActive: Boolean(this.connectedSourceAddress),
    };
  }

  async configure(options: {
    readonly enabled?: boolean;
    readonly adapterId?: string;
    readonly acceptOnlyTrusted?: boolean;
    readonly targetDeviceIds?: readonly string[];
  }): Promise<BluetoothReceiverState> {
    if (options.adapterId) this.adapterId = options.adapterId;
    if (options.acceptOnlyTrusted !== undefined) {
      this.acceptOnlyTrusted = options.acceptOnlyTrusted;
    }
    if (options.targetDeviceIds) {
      this.activeTargetDeviceIds = this.filterFeedbackTargets(options.targetDeviceIds);
    }
    if (options.enabled !== undefined && options.enabled !== this.enabled) {
      this.enabled = options.enabled;
      if (!this.enabled) {
        await this.disableDiscoverable();
        await this.disconnectSource();
      }
    }
    return this.state();
  }

  trustSourceDevice(address: string, trusted = true): void {
    const norm = normalizeBluetoothAddress(address);
    if (trusted) this.trustedAddresses.add(norm);
    else this.trustedAddresses.delete(norm);
  }

  isTrusted(address: string): boolean {
    return this.trustedAddresses.has(normalizeBluetoothAddress(address));
  }

  /**
   * Opens a bounded pairing window (max 120 seconds) only when explicitly requested by the user.
   */
  async enableDiscoverableWindow(
    timeoutSec = 60,
    nowMs = Date.now(),
  ): Promise<BluetoothReceiverState> {
    if (!this.enabled) {
      throw new Error('bluetooth_receiver_disabled');
    }
    const clampedSec = Math.max(10, Math.min(120, Math.round(timeoutSec)));
    await this.host.setDiscoverable(this.adapterId, true, clampedSec);
    this.discoverable = true;
    this.discoverableExpiresAtMs = nowMs + clampedSec * 1000;
    if (this.discoverableTimer) clearTimeout(this.discoverableTimer);
    this.discoverableTimer = setTimeout(() => {
      void this.disableDiscoverable();
    }, clampedSec * 1000);
    return this.state(nowMs);
  }

  async disableDiscoverable(): Promise<void> {
    if (this.discoverableTimer) {
      clearTimeout(this.discoverableTimer);
      this.discoverableTimer = undefined;
    }
    this.discoverable = false;
    this.discoverableExpiresAtMs = undefined;
    await this.host.setDiscoverable(this.adapterId, false, 0).catch(() => undefined);
  }

  /**
   * Handles an authorized Bluetooth A2DP source connecting to this Hub and routes it
   * into the production Haus media graph while guarding against feedback loops.
   */
  async handleIncomingSourceConnected(input: {
    readonly sourceAddress: string;
    readonly sourceName: string;
    readonly targetDeviceIds?: readonly string[];
  }): Promise<{ readonly accepted: boolean; readonly routeId?: string; readonly reason?: string }> {
    if (!this.enabled) {
      return { accepted: false, reason: 'bluetooth_receiver_disabled' };
    }
    const normAddr = normalizeBluetoothAddress(input.sourceAddress);
    if (this.acceptOnlyTrusted && !this.trustedAddresses.has(normAddr) && !this.discoverable) {
      return { accepted: false, reason: 'bluetooth_source_untrusted' };
    }
    if (this.discoverable) {
      this.trustedAddresses.add(normAddr);
      await this.disableDiscoverable();
    }

    const requestedTargets = input.targetDeviceIds ?? this.activeTargetDeviceIds;
    const safeTargets = this.filterFeedbackTargets(requestedTargets, normAddr);
    if (safeTargets.length === 0) {
      return { accepted: false, reason: 'no_safe_non_loopback_targets' };
    }

    if (this.activeRouteId) {
      await this.host.stopMediaRoute(this.activeRouteId).catch(() => undefined);
    }

    this.connectedSourceAddress = normAddr;
    this.connectedSourceName = input.sourceName;
    this.activeTargetDeviceIds = safeTargets;

    const started = await this.host.startMediaRouteForBluetoothSource({
      sourceAddress: normAddr,
      sourceName: input.sourceName,
      targetDeviceIds: safeTargets,
    });
    this.activeRouteId = started.routeId;
    return { accepted: true, routeId: started.routeId };
  }

  async ingestIncomingAudioFrame(
    interleavedFloat32: Float32Array,
    sampleRate: number,
    channels: number,
    ptsUs: number,
  ): Promise<boolean> {
    if (!this.enabled || !this.activeRouteId) return false;
    await this.host.ingestPcm(this.activeRouteId, interleavedFloat32, sampleRate, channels, ptsUs);
    return true;
  }

  updateAvrcpTrack(track: BluetoothAvrcpTrack): void {
    this.avrcpTrack = track;
  }

  async disconnectSource(): Promise<void> {
    const routeId = this.activeRouteId;
    this.activeRouteId = undefined;
    this.connectedSourceAddress = undefined;
    this.connectedSourceName = undefined;
    this.avrcpTrack = undefined;
    if (routeId) {
      await this.host.stopMediaRoute(routeId).catch(() => undefined);
    }
  }

  private filterFeedbackTargets(
    targets: readonly string[],
    sourceAddr = this.connectedSourceAddress,
  ): string[] {
    if (!sourceAddr) return [...targets];
    const compact = normalizeBluetoothAddress(sourceAddr).replaceAll(':', '').toLowerCase();
    return targets.filter((id) => !id.toLowerCase().includes(compact));
  }
}
