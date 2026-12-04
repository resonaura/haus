/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  detectBluetoothProfileTransition,
  normalizeBluetoothAddress,
  type BluetoothAdapterDescriptor,
  type BluetoothAudioDevice,
  type BluetoothOwnershipLease,
  type BluetoothPlatformCapabilityRow,
  type BluetoothReceiverState,
  type ExtendedCalibrationProfile,
} from '@haus/core/media';
import {
  BluezDbusAdapter,
  DistributedBluetoothOwnershipCoordinator,
  getBluetoothPlatformSupportMatrix,
  HubBluetoothAudioReceiver,
  LinuxBluetoothSinkCapture,
  probeMacOsBluetoothAudioDevices,
  type BluetoothOwnershipAcquireResult,
  type LinuxBluetoothCaptureOptions,
  type LinuxBluetoothCaptureState,
} from '@haus/media';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import type { HubAuthService } from '../auth/service.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import { MediaClusterBridge } from './cluster-bridge.js';
import { HUB_MEDIA_SERVICE, type HubMediaService } from './media.service.js';

export interface HubBluetoothOverview {
  readonly hubId: string;
  readonly adapters: readonly BluetoothAdapterDescriptor[];
  readonly devices: readonly BluetoothAudioDevice[];
  readonly leases: readonly BluetoothOwnershipLease[];
  readonly receiver: BluetoothReceiverState;
  readonly supportMatrix: readonly BluetoothPlatformCapabilityRow[];
  readonly invalidatedCalibrationReasons: Readonly<Record<string, readonly string[]>>;
}

/**
 * First-class Hub distributed Bluetooth audio manager.
 * Manages Bluetooth adapters, explicit user discovery/pairing/connection, cluster-wide
 * single-owner connection leases, A2DP<->HFP profile-change calibration invalidation,
 * and Hub A2DP sink receiver routing into the production media graph.
 */
@Injectable()
export class HubBluetoothService implements OnModuleDestroy {
  private readonly bluez: BluezDbusAdapter;
  readonly ownership = new DistributedBluetoothOwnershipCoordinator(60_000);
  readonly receiver: HubBluetoothAudioReceiver;

  private readonly devices = new Map<string, BluetoothAudioDevice>();
  private readonly invalidatedReasons = new Map<string, readonly string[]>();
  private readonly extendedProfiles = new Map<string, ExtendedCalibrationProfile>();
  private activeSinkCapture?: LinuxBluetoothSinkCapture;

  constructor(
    @Optional() @Inject(HUB_AUTH_SERVICE) private readonly authService?: HubAuthService,
    @Optional() @Inject(HUB_MEDIA_SERVICE) private readonly mediaService?: HubMediaService,
    @Optional() @Inject(LIVE_SERVICE) private readonly liveService?: LiveService,
    @Optional() @Inject(MediaClusterBridge) private readonly clusterBridge?: MediaClusterBridge,
  ) {
    const hubId = this.getHubId();
    this.bluez = new BluezDbusAdapter(hubId);
    this.receiver = new HubBluetoothAudioReceiver(hubId, 'hci0', {
      setDiscoverable: (adapterId, enabled, timeoutSec) =>
        this.bluez.setDiscoverable(adapterId, enabled, timeoutSec),
      startMediaRouteForBluetoothSource: async (input) => {
        if (!this.mediaService) {
          return { routeId: `bt-route-${Date.now()}` };
        }
        const record = await this.mediaService.startRoute({
          actor: {
            userId: 'hub-bluetooth-receiver',
            role: 'admin',
            homeId: this.mediaService.getAuthoritativeHomeId(),
            grantedScopes: ['media:play', 'media:system-audio', 'media:manage-groups'],
          },
          sourceKind: 'hub-input',
          sourceLabel: `${input.sourceName} (Bluetooth)`,
          destinationDeviceIds: input.targetDeviceIds,
        });
        return { routeId: record.routeId };
      },
      stopMediaRoute: async (routeId) => {
        await this.mediaService?.stopRoute(routeId);
      },
      ingestPcm: async (routeId, interleaved, _sampleRate, channels, ptsUs) => {
        if (!this.mediaService) return;
        await this.mediaService.ingestRoutePcm({
          routeId,
          actor: {
            userId: 'hub-bluetooth-receiver',
            role: 'admin',
            homeId: this.mediaService.getAuthoritativeHomeId(),
            grantedScopes: ['media:play', 'media:system-audio', 'media:manage-groups'],
          },
          interleavedFloat32: interleaved,
          channels,
          ptsUs,
        });
      },
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.stopReceiverOsCapture();
    await this.receiver.disconnectSource().catch(() => undefined);
  }

  getHubId(): string {
    return this.authService?.getIdentitySummary().hubId ?? 'hub-standalone-01';
  }

  applyRemotePeerLease(input: {
    readonly lease: BluetoothOwnershipLease;
    readonly explicitUserTransfer?: boolean;
  }): BluetoothOwnershipAcquireResult {
    const prev = this.ownership.getOwner(input.lease.deviceAddress);
    const res = this.ownership.applyPeerLeaseClaim(input);
    if (
      res.granted &&
      prev &&
      prev.ownerHubId === this.getHubId() &&
      input.lease.ownerHubId !== this.getHubId()
    ) {
      if (process.platform === 'linux') {
        void this.bluez.disconnect(prev.ownerAdapterId, prev.deviceAddress).catch(() => undefined);
      }
      this.liveService?.publish('media');
    }
    return res;
  }

  async startReceiverOsCapture(
    options: Omit<LinuxBluetoothCaptureOptions, 'onAudioFrame'>,
  ): Promise<LinuxBluetoothCaptureState> {
    await this.stopReceiverOsCapture();
    const capture = new LinuxBluetoothSinkCapture({
      ...options,
      onAudioFrame: async (pcm, sr, ch, ptsUs) => {
        await this.receiver.ingestIncomingAudioFrame(pcm, sr, ch, ptsUs);
      },
    });
    this.activeSinkCapture = capture;
    return capture.start();
  }

  async stopReceiverOsCapture(): Promise<void> {
    const cap = this.activeSinkCapture;
    this.activeSinkCapture = undefined;
    if (cap) await cap.stop().catch(() => undefined);
  }

  getReceiverOsCaptureState(): LinuxBluetoothCaptureState | undefined {
    return this.activeSinkCapture?.state();
  }

  registerExtendedCalibrationProfile(profile: ExtendedCalibrationProfile): void {
    this.extendedProfiles.set(profile.id, profile);
  }

  listExtendedCalibrationProfiles(): readonly ExtendedCalibrationProfile[] {
    return [...this.extendedProfiles.values()];
  }

  async refreshFromHost(): Promise<HubBluetoothOverview> {
    const now = Date.now();
    const hubId = this.getHubId();
    if (process.platform === 'linux') {
      const inspected = await this.bluez.inspectManagedObjects(now);
      for (const adapter of inspected.adapters) {
        this.ownership.registerAdapter(adapter);
      }
      for (const dev of inspected.devices) {
        this.upsertDeviceWithTransitionCheck(dev);
      }
    } else if (process.platform === 'darwin') {
      const macDevs = await probeMacOsBluetoothAudioDevices(hubId, undefined, now);
      for (const dev of macDevs) {
        this.upsertDeviceWithTransitionCheck(dev);
      }
    }
    return this.getOverview();
  }

  /**
   * Ingests updated Bluetooth device state (from local BlueZ/OS probe or cluster peer Hub),
   * detects A2DP<->HFP or codec changes, and automatically invalidates affected calibration profiles.
   */
  upsertDeviceWithTransitionCheck(next: BluetoothAudioDevice): {
    readonly invalidatedProfiles: readonly string[];
  } {
    const key = normalizeBluetoothAddress(next.address);
    const prev = this.devices.get(key);
    this.devices.set(key, next);

    const invalidatedProfiles: string[] = [];
    if (prev) {
      const transition = detectBluetoothProfileTransition({
        previousProfile: prev.activeProfile,
        nextProfile: next.activeProfile,
        previousCodec: prev.negotiatedCodec,
        nextCodec: next.negotiatedCodec,
        previousSampleRate: prev.sampleRate,
        nextSampleRate: next.sampleRate,
      });
      if (transition.invalidated) {
        this.invalidatedReasons.set(key, transition.reasons);
        for (const [profId, prof] of this.extendedProfiles) {
          if (
            prof.physicalDeviceId === next.id ||
            prof.endpointId.includes(key.replaceAll(':', '').toLowerCase())
          ) {
            this.extendedProfiles.set(profId, {
              ...prof,
              invalidatedReason: transition.reasons.join(','),
            });
            invalidatedProfiles.push(profId);
          }
        }
      }
    }
    return { invalidatedProfiles };
  }

  getOverview(): HubBluetoothOverview {
    const reasonsObj: Record<string, readonly string[]> = {};
    for (const [k, v] of this.invalidatedReasons) reasonsObj[k] = v;
    return {
      hubId: this.getHubId(),
      adapters: this.ownership.listAdapters(),
      devices: [...this.devices.values()],
      leases: this.ownership.listLeases(),
      receiver: this.receiver.state(),
      supportMatrix: getBluetoothPlatformSupportMatrix(),
      invalidatedCalibrationReasons: reasonsObj,
    };
  }

  async setDiscovery(adapterId: string, enabled: boolean): Promise<{ readonly ok: boolean }> {
    const ok =
      process.platform === 'linux' ? await this.bluez.setDiscovery(adapterId, enabled) : false;
    this.liveService?.publish('media');
    return { ok };
  }

  /** Explicit user-initiated pairing only (never called automatically during scans). */
  async pairDevice(input: {
    readonly adapterId?: string;
    readonly address: string;
    readonly trust?: boolean;
  }): Promise<{
    readonly ok: boolean;
    readonly lease?: BluetoothOwnershipLease;
    readonly reason: string;
  }> {
    const adapterId = input.adapterId ?? 'hci0';
    const addr = normalizeBluetoothAddress(input.address);
    const claim = this.ownership.acquireOwnership({
      deviceAddress: addr,
      hubId: this.getHubId(),
      adapterId,
      reason: 'explicit_user_pair',
      explicitUserTransfer: true,
    });
    if (!claim.granted) return { ok: false, reason: claim.reason };

    const ok = process.platform === 'linux' ? await this.bluez.pair(adapterId, addr) : false;
    if (ok && input.trust !== false) {
      await this.bluez.trust(adapterId, addr, true);
    }
    this.liveService?.publish('media');
    return { ok, lease: claim.lease, reason: ok ? 'paired' : 'platform_pairing_unavailable' };
  }

  async connectDevice(input: {
    readonly adapterId?: string;
    readonly address: string;
    readonly explicitTransfer?: boolean;
  }): Promise<{
    readonly ok: boolean;
    readonly lease?: BluetoothOwnershipLease;
    readonly reason: string;
  }> {
    const adapterId = input.adapterId ?? 'hci0';
    const addr = normalizeBluetoothAddress(input.address);
    const hubId = this.getHubId();
    const claim = this.ownership.acquireOwnership({
      deviceAddress: addr,
      hubId,
      adapterId,
      reason: 'explicit_user_connect',
      explicitUserTransfer: Boolean(input.explicitTransfer),
    });
    if (!claim.granted || !claim.lease) return { ok: false, reason: claim.reason };

    if (this.clusterBridge?.hasTrustedPeers()) {
      const peerRes = await this.clusterBridge.broadcastBluetoothLeaseClaim({
        action: 'claim',
        deviceAddress: addr,
        ownerHubId: hubId,
        lease: claim.lease,
        explicitUserTransfer: Boolean(input.explicitTransfer),
      });
      if (peerRes.conflict) {
        this.ownership.releaseOwnership(addr, hubId);
        return { ok: false, reason: 'cluster_peer_bluetooth_ownership_conflict' };
      }
    }

    const ok = process.platform === 'linux' ? await this.bluez.connect(adapterId, addr) : false;
    this.liveService?.publish('media');
    return {
      ok: ok || Boolean(this.clusterBridge?.hasTrustedPeers()),
      lease: claim.lease,
      reason: ok ? 'connected' : 'lease_acquired_platform_connect_unavailable',
    };
  }

  async disconnectDevice(input: {
    readonly adapterId?: string;
    readonly address: string;
  }): Promise<{ readonly ok: boolean }> {
    const adapterId = input.adapterId ?? 'hci0';
    const addr = normalizeBluetoothAddress(input.address);
    const hubId = this.getHubId();
    const ok = process.platform === 'linux' ? await this.bluez.disconnect(adapterId, addr) : true;
    this.ownership.releaseOwnership(addr, hubId);
    if (this.clusterBridge?.hasTrustedPeers()) {
      await this.clusterBridge.broadcastBluetoothLeaseClaim({
        action: 'release',
        deviceAddress: addr,
        ownerHubId: hubId,
      });
    }
    this.liveService?.publish('media');
    return { ok };
  }

  async forgetDevice(input: {
    readonly adapterId?: string;
    readonly address: string;
  }): Promise<{ readonly ok: boolean }> {
    const adapterId = input.adapterId ?? 'hci0';
    const addr = normalizeBluetoothAddress(input.address);
    const hubId = this.getHubId();
    const ok = process.platform === 'linux' ? await this.bluez.remove(adapterId, addr) : true;
    this.ownership.releaseOwnership(addr, hubId);
    if (this.clusterBridge?.hasTrustedPeers()) {
      await this.clusterBridge.broadcastBluetoothLeaseClaim({
        action: 'release',
        deviceAddress: addr,
        ownerHubId: hubId,
      });
    }
    this.devices.delete(addr);
    this.liveService?.publish('media');
    return { ok };
  }

  async configureReceiver(options: {
    readonly enabled?: boolean;
    readonly adapterId?: string;
    readonly acceptOnlyTrusted?: boolean;
    readonly targetDeviceIds?: readonly string[];
  }): Promise<BluetoothReceiverState> {
    const st = await this.receiver.configure(options);
    if (options.enabled === false) {
      await this.stopReceiverOsCapture();
    }
    this.liveService?.publish('media');
    return st;
  }

  async enableReceiverPairingWindow(timeoutSec = 60): Promise<BluetoothReceiverState> {
    const st = await this.receiver.enableDiscoverableWindow(timeoutSec);
    this.liveService?.publish('media');
    return st;
  }
}
