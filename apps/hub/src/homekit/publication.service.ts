/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import {
  evaluatePublicationRoute,
  HomeKitPublicationManager,
  mapDeviceToHap,
  type BridgedAccessorySummary,
  type DeviceHapMapping,
  type HomeKitBridgeIdentity,
  type HomeKitBridgeOverview,
  type HomeKitPublicationStorage,
  type HomeKitSetupData,
  type HomeKitStandaloneIdentity,
  type PublicationGraphAuditReport,
  type PublishedAccessoryOverview,
} from '@haus/homekit';
import type { HausDevice } from '@haus/core';
import { HomeKitIdentityStore } from './identity-store.js';
import { suggestBridges, type BridgeSuggestion } from './suggestions.js';
import { Transactions } from '../storage/transactions.js';
import { STANDALONE_HOME_SERVICE, StandaloneHomeService } from '../home/home.service.js';
import { ClusterSyncService } from '../cluster/sync/service.js';

export interface EligibleBridgeDeviceSummary {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly roomId?: string;
  readonly serviceType: string;
  readonly characteristicCount: number;
  readonly bridgedByBridgeId?: string;
}

export interface HomeKitBridgesWorkspaceSnapshot {
  readonly bridges: readonly HomeKitBridgeOverview[];
  readonly eligibleDevices: readonly EligibleBridgeDeviceSummary[];
  readonly suggestions: readonly BridgeSuggestion[];
}

function bridgeStorageKey(id: string): string {
  return id === 'haus-bridge' ? 'haus-bridge' : `bridge:${id}`;
}

function bridgeDevicesKey(id: string): string {
  return `bridge_devices:${id}`;
}

class HubDatabasePublicationStorage implements HomeKitPublicationStorage {
  private readonly store?: HomeKitIdentityStore;
  private readonly inMemoryBridges = new Map<string, HomeKitBridgeIdentity>();
  private readonly inMemoryBridgeDevices = new Map<string, readonly string[]>();
  private readonly inMemoryStandalone = new Map<string, HomeKitStandaloneIdentity>();

  constructor(
    transactions?: Transactions,
    private readonly onIdentityChanged?: (identityId: string) => void,
  ) {
    if (transactions) {
      this.store = new HomeKitIdentityStore(transactions);
    }
  }

  async getBridgeIdentity(id = 'haus-bridge'): Promise<HomeKitBridgeIdentity | null> {
    if (this.store) {
      const items = await this.store.list();
      const key = bridgeStorageKey(id);
      const found = items.find((i) => i.cameraId === key || i.cameraId === id);
      if (found?.value) {
        try {
          return JSON.parse(found.value) as HomeKitBridgeIdentity;
        } catch {
          return null;
        }
      }
      return null;
    }
    return this.inMemoryBridges.get(id) ?? null;
  }

  async listBridgeIdentities(): Promise<readonly HomeKitBridgeIdentity[]> {
    if (this.store) {
      const items = await this.store.list();
      const results: HomeKitBridgeIdentity[] = [];
      for (const item of items) {
        if (item.cameraId === 'haus-bridge' || item.cameraId.startsWith('bridge:')) {
          try {
            results.push(JSON.parse(item.value) as HomeKitBridgeIdentity);
          } catch {
            // Ignore malformed record
          }
        }
      }
      return results;
    }
    return Array.from(this.inMemoryBridges.values());
  }

  async saveBridgeIdentity(identity: HomeKitBridgeIdentity): Promise<void> {
    const key = bridgeStorageKey(identity.id);
    if (this.store) {
      await this.store.save(key, JSON.stringify(identity));
      this.onIdentityChanged?.(key);
      return;
    }
    this.inMemoryBridges.set(identity.id, identity);
    this.onIdentityChanged?.(key);
  }

  async deleteBridgeIdentity(id: string): Promise<void> {
    const key = bridgeStorageKey(id);
    if (this.store) {
      await this.store.delete(key);
      this.onIdentityChanged?.(key);
      return;
    }
    this.inMemoryBridges.delete(id);
    this.onIdentityChanged?.(key);
  }

  async getBridgeDeviceIds(id: string): Promise<readonly string[]> {
    const key = bridgeDevicesKey(id);
    if (this.store) {
      const items = await this.store.list();
      const found = items.find((i) => i.cameraId === key);
      if (found?.value) {
        try {
          const parsed: unknown = JSON.parse(found.value);
          return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === 'string')
            : [];
        } catch {
          return [];
        }
      }
      return [];
    }
    return this.inMemoryBridgeDevices.get(id) ?? [];
  }

  async saveBridgeDeviceIds(id: string, deviceIds: readonly string[]): Promise<void> {
    const key = bridgeDevicesKey(id);
    if (this.store) {
      await this.store.save(key, JSON.stringify([...deviceIds]));
      this.onIdentityChanged?.(key);
      return;
    }
    this.inMemoryBridgeDevices.set(id, [...deviceIds]);
    this.onIdentityChanged?.(key);
  }

  async deleteBridgeDeviceIds(id: string): Promise<void> {
    const key = bridgeDevicesKey(id);
    if (this.store) {
      await this.store.delete(key);
      this.onIdentityChanged?.(key);
      return;
    }
    this.inMemoryBridgeDevices.delete(id);
    this.onIdentityChanged?.(key);
  }

  async getStandaloneIdentity(id: string): Promise<HomeKitStandaloneIdentity | null> {
    if (this.store) {
      const items = await this.store.list();
      const found = items.find((i) => i.cameraId === `standalone:${id}`);
      if (found?.value) {
        try {
          return JSON.parse(found.value) as HomeKitStandaloneIdentity;
        } catch {
          return null;
        }
      }
      return null;
    }
    return this.inMemoryStandalone.get(id) ?? null;
  }

  async listStandaloneIdentities(): Promise<readonly HomeKitStandaloneIdentity[]> {
    if (this.store) {
      const items = await this.store.list();
      const results: HomeKitStandaloneIdentity[] = [];
      for (const item of items) {
        if (item.cameraId.startsWith('standalone:')) {
          try {
            results.push(JSON.parse(item.value) as HomeKitStandaloneIdentity);
          } catch {
            // Ignore malformed JSON
          }
        }
      }
      return results;
    }
    return Array.from(this.inMemoryStandalone.values());
  }

  async saveStandaloneIdentity(identity: HomeKitStandaloneIdentity): Promise<void> {
    if (this.store) {
      await this.store.save(`standalone:${identity.id}`, JSON.stringify(identity));
      this.onIdentityChanged?.(`standalone:${identity.id}`);
      return;
    }
    this.inMemoryStandalone.set(identity.id, identity);
    this.onIdentityChanged?.(`standalone:${identity.id}`);
  }

  async deleteStandaloneIdentity(id: string): Promise<void> {
    if (this.store) {
      await this.store.delete(`standalone:${id}`);
      this.onIdentityChanged?.(`standalone:${id}`);
      return;
    }
    this.inMemoryStandalone.delete(id);
    this.onIdentityChanged?.(`standalone:${id}`);
  }
}

@Injectable()
export class HomeKitPublicationService implements OnApplicationBootstrap {
  private readonly logger = new Logger(HomeKitPublicationService.name);
  public readonly manager: HomeKitPublicationManager;

  constructor(
    @Optional() private readonly transactions?: Transactions,
    @Optional()
    @Inject(STANDALONE_HOME_SERVICE)
    private readonly homeService?: StandaloneHomeService,
    @Optional()
    @Inject(ClusterSyncService)
    private readonly syncService?: ClusterSyncService,
  ) {
    const storage = new HubDatabasePublicationStorage(this.transactions, (identityId) => {
      void this.syncService
        ?.notifyLocalCredentialOrConfigChange('credential', `homekit:${identityId}`)
        .catch(() => undefined);
    });
    this.manager = new HomeKitPublicationManager({ storage });
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.manager.initialize((id) => this.resolveDevice(id));
      this.logger.log('HomeKit publication manager initialized successfully');
    } catch (err: unknown) {
      this.logger.error(`Failed to initialize HomeKit publication manager: ${err}`);
    }
  }

  public getBridgeSetup(): HomeKitSetupData {
    return this.manager.getBridgeSetupData();
  }

  public getBridgedDevices(): readonly HausDevice[] {
    return this.manager.getBridgedDevices();
  }

  public getBridgeSuggestions(): readonly BridgeSuggestion[] {
    const allDevices = this.listHomeDevices();
    const bridgedIds = new Set(
      this.manager.listBridges().flatMap((bridge) => bridge.devices.map((d) => d.id)),
    );
    return suggestBridges(allDevices, bridgedIds);
  }

  public getBridgesWorkspace(): HomeKitBridgesWorkspaceSnapshot {
    const allDevices = this.listHomeDevices();
    const bridges = this.manager.listBridges();
    const bridgedIds = new Set(bridges.flatMap((bridge) => bridge.devices.map((d) => d.id)));
    const eligibleDevices: EligibleBridgeDeviceSummary[] = [];

    for (const device of allDevices) {
      if (!evaluatePublicationRoute(device).eligibleForBridge) continue;
      const mapping = mapDeviceToHap(device);
      if (mapping.characteristics.length === 0) continue;
      eligibleDevices.push({
        id: device.id,
        name: device.name,
        category: device.category,
        roomId: device.roomId,
        serviceType: mapping.serviceType,
        characteristicCount: mapping.characteristics.length,
        bridgedByBridgeId: this.manager.findBridgeIdForDevice(device.id),
      });
    }
    eligibleDevices.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

    return {
      bridges,
      eligibleDevices,
      suggestions: suggestBridges(allDevices, bridgedIds),
    };
  }

  public async createBridge(input: {
    readonly name: string;
    readonly deviceIds?: readonly string[];
  }): Promise<HomeKitBridgeOverview> {
    const devices = await this.resolveDeviceList(input.deviceIds ?? []);
    return this.manager.createBridge({ name: input.name, devices });
  }

  public async updateBridge(
    bridgeId: string,
    patch: { readonly name?: string; readonly deviceIds?: readonly string[] },
  ): Promise<HomeKitBridgeOverview> {
    const devices =
      patch.deviceIds !== undefined ? await this.resolveDeviceList(patch.deviceIds) : undefined;
    return this.manager.updateBridge(bridgeId, {
      name: patch.name,
      devices,
    });
  }

  public async resetNamedBridge(bridgeId: string): Promise<HomeKitBridgeOverview> {
    return this.manager.resetNamedBridgePairing(bridgeId);
  }

  public async deleteBridge(bridgeId: string): Promise<boolean> {
    return this.manager.deleteBridge(bridgeId);
  }

  public async addDeviceToBridge(deviceId: string): Promise<BridgedAccessorySummary> {
    const device = await this.resolveDevice(deviceId);
    if (!device) {
      throw new Error(`Device not found: ${deviceId}`);
    }
    return this.manager.addDeviceToBridge(device);
  }

  public async removeDeviceFromBridge(deviceId: string): Promise<boolean> {
    return this.manager.removeDeviceFromBridge(deviceId);
  }

  public async selectBridgeDevices(
    deviceIds: readonly string[],
  ): Promise<PublicationGraphAuditReport> {
    const devices = await this.resolveDeviceList(deviceIds);
    return this.manager.selectBridgeDevices(devices);
  }

  public async resetBridgePairing(): Promise<HomeKitSetupData> {
    return this.manager.resetBridgePairing();
  }

  public async reauthorizeBridge(
    allowedControllerIds: readonly string[],
  ): Promise<HomeKitBridgeIdentity> {
    return this.manager.reauthorizeBridge(allowedControllerIds);
  }

  public listPublishedAccessories(): readonly PublishedAccessoryOverview[] {
    return this.manager.listPublishedAccessories();
  }

  public async getDeviceMapping(deviceId: string): Promise<DeviceHapMapping> {
    const device = await this.resolveDevice(deviceId);
    if (!device) {
      throw new Error(`Device not found: ${deviceId}`);
    }
    return this.manager.getDeviceMapping(device);
  }

  public async publishStandaloneCamera(
    deviceId: string,
    port?: number,
  ): Promise<HomeKitStandaloneIdentity> {
    const device = await this.resolveDevice(deviceId);
    if (!device) {
      throw new Error(`Device not found: ${deviceId}`);
    }
    return this.manager.publishStandaloneCamera(device, port);
  }

  public async unpublishStandalone(id: string): Promise<boolean> {
    return this.manager.unpublishStandalone(id);
  }

  public getStandaloneSetupData(id: string): HomeKitSetupData | null {
    return this.manager.getStandaloneSetupData(id);
  }

  public async resetStandalonePairing(id: string): Promise<HomeKitSetupData> {
    return this.manager.resetStandalonePairing(id);
  }

  public async reauthorizeStandalone(
    id: string,
    allowedControllerIds: readonly string[],
  ): Promise<HomeKitStandaloneIdentity> {
    return this.manager.reauthorizeStandalone(id, allowedControllerIds);
  }

  private listHomeDevices(): readonly HausDevice[] {
    return typeof this.homeService?.listDevices === 'function'
      ? this.homeService.listDevices()
      : [];
  }

  private async resolveDeviceList(deviceIds: readonly string[]): Promise<HausDevice[]> {
    const devices: HausDevice[] = [];
    for (const id of deviceIds) {
      const device = await this.resolveDevice(id);
      if (device) devices.push(device);
    }
    return devices;
  }

  private async resolveDevice(deviceId: string): Promise<HausDevice | null> {
    if (!this.homeService) return null;
    const snap = await this.homeService.getDevice(deviceId);
    return snap ?? null;
  }
}
