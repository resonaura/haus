/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HausDevice } from '@haus/core';
import { HAPBridge, type BridgedAccessorySummary } from './bridge.js';
import { ManagedStandaloneAccessories } from './standalone.js';
import { HomeKitCategory } from './types.js';
import {
  auditPublicationGraph,
  evaluatePublicationRoute,
  type PublicationGraphAuditReport,
} from './publication-graph.js';
import { mapDeviceToHap, type DeviceHapMapping } from './mapping.js';
import {
  ManagedHomeKitBridges,
  generateHapPin,
  generateHapSetupId,
  type HomeKitBridgeOverview,
} from './bridges-manager.js';

export type { HomeKitBridgeOverview } from './bridges-manager.js';

export interface HomeKitPairedController {
  readonly id: string;
  readonly publicKey: string;
  readonly permissions: number;
}

export interface HomeKitBridgeIdentity {
  readonly id: string;
  readonly name: string;
  readonly username: string; // MAC format "XX:XX:XX:XX:XX:XX"
  readonly pin: string; // "XXX-XX-XXX"
  readonly setupId: string; // 4 alphanumeric chars
  readonly port: number;
  readonly configNumber: number;
  readonly pairedControllers: readonly HomeKitPairedController[];
  readonly userCreated?: boolean;
}

export interface HomeKitStandaloneIdentity {
  readonly id: string;
  readonly name: string;
  readonly category: HomeKitCategory;
  readonly username: string;
  readonly pin: string;
  readonly setupId: string;
  readonly port: number;
  readonly configNumber: number;
  readonly pairedControllers: readonly HomeKitPairedController[];
}

export interface HomeKitPublicationStorage {
  getBridgeIdentity(id?: string): Promise<HomeKitBridgeIdentity | null>;
  listBridgeIdentities?(): Promise<readonly HomeKitBridgeIdentity[]>;
  saveBridgeIdentity(identity: HomeKitBridgeIdentity): Promise<void>;
  deleteBridgeIdentity?(id: string): Promise<void>;
  getBridgeDeviceIds?(id: string): Promise<readonly string[]>;
  saveBridgeDeviceIds?(id: string, deviceIds: readonly string[]): Promise<void>;
  deleteBridgeDeviceIds?(id: string): Promise<void>;
  getStandaloneIdentity(id: string): Promise<HomeKitStandaloneIdentity | null>;
  listStandaloneIdentities(): Promise<readonly HomeKitStandaloneIdentity[]>;
  saveStandaloneIdentity(identity: HomeKitStandaloneIdentity): Promise<void>;
  deleteStandaloneIdentity(id: string): Promise<void>;
}

export interface HomeKitSetupData {
  readonly id: string;
  readonly name: string;
  readonly username: string;
  readonly pin: string;
  readonly setupId: string;
  readonly setupUri: string;
  readonly paired: boolean;
  readonly controllerCount: number;
  readonly category: HomeKitCategory;
}

export interface PublishedAccessoryOverview {
  readonly id: string;
  readonly name: string;
  readonly kind: 'bridge' | 'standalone';
  readonly paired: boolean;
  readonly controllerCount: number;
  readonly setupUri: string;
  readonly mapping: DeviceHapMapping | null;
}

/**
 * Unified Apple HomeKit Publication Manager.
 * Orchestrates multi-accessory bridge publishing, standalone camera publication,
 * persistent identities and pairing states, removal/reset/reauthorization,
 * and transparent capability-to-characteristic mapping.
 */
export class HomeKitPublicationManager {
  private readonly storage: HomeKitPublicationStorage;
  private bridgeIdentity!: HomeKitBridgeIdentity;
  private readonly standalone: ManagedStandaloneAccessories;
  private hapBridge!: HAPBridge;
  private readonly bridgedDevices = new Map<string, HausDevice>();
  private readonly bridges: ManagedHomeKitBridges;

  constructor(options: { storage: HomeKitPublicationStorage }) {
    this.storage = options.storage;
    this.standalone = new ManagedStandaloneAccessories(this.storage);
    this.bridges = new ManagedHomeKitBridges(
      this.storage,
      () => new Set(this.standalone.identities.keys()),
      () =>
        new Set<number>([
          this.bridgeIdentity?.port ?? 51826,
          ...[...this.standalone.identities.values()].map((s) => s.port),
        ]),
    );
  }

  public async initialize(
    resolveDevice?: (id: string) => Promise<HausDevice | null> | HausDevice | null,
  ): Promise<void> {
    // 1. Load or initialize bridge identity
    let loadedBridge = await this.storage.getBridgeIdentity('haus-bridge');
    if (!loadedBridge) {
      loadedBridge = {
        id: 'haus-bridge',
        name: 'Haus Bridge',
        username: '00:11:22:33:44:55',
        pin: '031-45-154',
        setupId: 'HAUS',
        port: 51826,
        configNumber: 1,
        pairedControllers: [],
      };
      await this.storage.saveBridgeIdentity(loadedBridge);
    }
    this.bridgeIdentity = loadedBridge;

    this.hapBridge = new HAPBridge({
      name: this.bridgeIdentity.name,
      pin: this.bridgeIdentity.pin,
      setupId: this.bridgeIdentity.setupId,
      username: this.bridgeIdentity.username,
      port: this.bridgeIdentity.port,
    });
    await this.hapBridge.start();
    this.bridges.registerEntry(this.bridgeIdentity, this.hapBridge, this.bridgedDevices);

    // 2. Load standalone identities
    await this.standalone.load();

    // 3. Load user-created bridges and reattach persisted devices
    await this.bridges.loadExtraBridges(resolveDevice);
  }

  private syncDefaultBridgeEntry(): void {
    this.bridges.registerEntry(this.bridgeIdentity, this.hapBridge, this.bridgedDevices);
  }

  public listBridges(): readonly HomeKitBridgeOverview[] {
    return this.bridges.listActiveBridges();
  }

  public getNamedBridge(bridgeId: string): HomeKitBridgeOverview | null {
    return this.bridges.getBridgeOverview(bridgeId);
  }

  public findBridgeIdForDevice(deviceId: string): string | undefined {
    return this.bridges.findBridgeIdForDevice(deviceId);
  }

  public createBridge(input: {
    readonly name: string;
    readonly devices?: readonly HausDevice[];
    readonly port?: number;
  }): Promise<HomeKitBridgeOverview> {
    return this.bridges.createBridge(input);
  }

  public async updateBridge(
    bridgeId: string,
    patch: { readonly name?: string; readonly devices?: readonly HausDevice[] },
  ): Promise<HomeKitBridgeOverview> {
    const updated = await this.bridges.updateBridge(bridgeId, patch);
    if (bridgeId === 'haus-bridge') {
      const entry = this.bridges.getEntry('haus-bridge');
      if (entry) {
        this.bridgeIdentity = entry.identity;
        this.hapBridge = entry.hapBridge;
      }
    }
    return updated;
  }

  public async resetNamedBridgePairing(bridgeId: string): Promise<HomeKitBridgeOverview> {
    const updated = await this.bridges.resetBridgePairing(bridgeId);
    if (bridgeId === 'haus-bridge') {
      const entry = this.bridges.getEntry('haus-bridge');
      if (entry) {
        this.bridgeIdentity = entry.identity;
        this.hapBridge = entry.hapBridge;
      }
    }
    return updated;
  }

  public async deleteBridge(bridgeId: string): Promise<boolean> {
    const deleted = await this.bridges.deleteBridge(bridgeId);
    if (bridgeId === 'haus-bridge') {
      const entry = this.bridges.getEntry('haus-bridge');
      if (entry) {
        this.bridgeIdentity = entry.identity;
        this.hapBridge = entry.hapBridge;
      }
    }
    return deleted;
  }

  public getBridgeSetupData(): HomeKitSetupData {
    return {
      id: this.bridgeIdentity.id,
      name: this.bridgeIdentity.name,
      username: this.bridgeIdentity.username,
      pin: this.bridgeIdentity.pin,
      setupId: this.bridgeIdentity.setupId,
      setupUri: this.hapBridge.setupUri,
      paired: this.bridgeIdentity.pairedControllers.length > 0,
      controllerCount: this.bridgeIdentity.pairedControllers.length,
      category: HomeKitCategory.BRIDGE,
    };
  }

  public getBridgedDevices(): readonly HausDevice[] {
    return Array.from(this.bridgedDevices.values());
  }

  public async addDeviceToBridge(device: HausDevice): Promise<BridgedAccessorySummary> {
    const summary = await this.hapBridge.addDevice(device);
    this.bridgedDevices.set(device.id, device);

    this.bridgeIdentity = {
      ...this.bridgeIdentity,
      configNumber: this.bridgeIdentity.configNumber + 1,
      userCreated: true,
    };
    this.syncDefaultBridgeEntry();
    await this.storage.saveBridgeIdentity(this.bridgeIdentity);
    await this.storage.saveBridgeDeviceIds?.('haus-bridge', [...this.bridgedDevices.keys()]);

    return summary;
  }

  public async removeDeviceFromBridge(deviceId: string): Promise<boolean> {
    const removedFromBridge = this.hapBridge.removeDevice(deviceId);
    const removedFromMap = this.bridgedDevices.delete(deviceId);

    if (removedFromBridge || removedFromMap) {
      this.bridgeIdentity = {
        ...this.bridgeIdentity,
        configNumber: this.bridgeIdentity.configNumber + 1,
      };
      this.syncDefaultBridgeEntry();
      await this.storage.saveBridgeIdentity(this.bridgeIdentity);
      await this.storage.saveBridgeDeviceIds?.('haus-bridge', [...this.bridgedDevices.keys()]);
      return true;
    }
    return false;
  }

  public async selectBridgeDevices(
    devices: readonly HausDevice[],
  ): Promise<PublicationGraphAuditReport> {
    const candidateIds = new Set(devices.map((d) => d.id));
    const standaloneIds = new Set(this.standalone.identities.keys());

    const audit = auditPublicationGraph(devices, {
      bridgeDeviceIds: candidateIds,
      standaloneDeviceIds: standaloneIds,
    });

    if (!audit.valid) {
      return audit;
    }

    // Clear existing bridge devices and add verified candidates
    for (const existingId of Array.from(this.bridgedDevices.keys())) {
      this.hapBridge.removeDevice(existingId);
      this.bridgedDevices.delete(existingId);
    }

    for (const device of devices) {
      const evaluation = evaluatePublicationRoute(device);
      if (evaluation.eligibleForBridge) {
        await this.hapBridge.addDevice(device);
        this.bridgedDevices.set(device.id, device);
      }
    }

    this.bridgeIdentity = {
      ...this.bridgeIdentity,
      configNumber: this.bridgeIdentity.configNumber + 1,
      userCreated: devices.length > 0 || this.bridgeIdentity.userCreated,
    };
    this.syncDefaultBridgeEntry();
    await this.storage.saveBridgeIdentity(this.bridgeIdentity);
    await this.storage.saveBridgeDeviceIds?.('haus-bridge', [...this.bridgedDevices.keys()]);

    return audit;
  }

  public async resetBridgePairing(): Promise<HomeKitSetupData> {
    const nextSetupId = generateHapSetupId();
    const nextPin = generateHapPin();

    this.bridgeIdentity = {
      ...this.bridgeIdentity,
      pin: nextPin,
      setupId: nextSetupId,
      configNumber: this.bridgeIdentity.configNumber + 1,
      pairedControllers: [],
    };
    await this.storage.saveBridgeIdentity(this.bridgeIdentity);

    // Reinstantiate HAPBridge with clean pairing state
    this.hapBridge = new HAPBridge({
      name: this.bridgeIdentity.name,
      pin: this.bridgeIdentity.pin,
      setupId: this.bridgeIdentity.setupId,
      username: this.bridgeIdentity.username,
      port: this.bridgeIdentity.port,
    });
    await this.hapBridge.start();

    // Re-bridge existing devices
    for (const device of this.bridgedDevices.values()) {
      await this.hapBridge.addDevice(device);
    }
    this.syncDefaultBridgeEntry();

    return this.getBridgeSetupData();
  }

  public async reauthorizeBridge(
    allowedControllerIds: readonly string[],
  ): Promise<HomeKitBridgeIdentity> {
    const allowedSet = new Set(allowedControllerIds);
    const retained = this.bridgeIdentity.pairedControllers.filter((c) => allowedSet.has(c.id));

    this.bridgeIdentity = {
      ...this.bridgeIdentity,
      pairedControllers: retained,
    };
    await this.storage.saveBridgeIdentity(this.bridgeIdentity);
    return this.bridgeIdentity;
  }

  public publishStandaloneCamera(
    device: HausDevice,
    port = 51830,
  ): Promise<HomeKitStandaloneIdentity> {
    return this.standalone.publishCamera(device, port);
  }

  public unpublishStandalone(id: string): Promise<boolean> {
    return this.standalone.unpublish(id);
  }

  public getStandaloneSetupData(id: string): HomeKitSetupData | null {
    return this.standalone.getSetupData(id);
  }

  public resetStandalonePairing(id: string): Promise<HomeKitSetupData> {
    return this.standalone.resetPairing(id);
  }

  public reauthorizeStandalone(
    id: string,
    allowedControllerIds: readonly string[],
  ): Promise<HomeKitStandaloneIdentity> {
    return this.standalone.reauthorize(id, allowedControllerIds);
  }

  public listPublishedAccessories(): readonly PublishedAccessoryOverview[] {
    const list: PublishedAccessoryOverview[] = [];

    const activeBridges = this.bridges.listActiveBridges();
    if (activeBridges.length === 0) {
      const bridgeSetup = this.getBridgeSetupData();
      list.push({
        id: bridgeSetup.id,
        name: bridgeSetup.name,
        kind: 'bridge',
        paired: bridgeSetup.paired,
        controllerCount: bridgeSetup.controllerCount,
        setupUri: bridgeSetup.setupUri,
        mapping: null,
      });
    } else {
      for (const bridge of activeBridges) {
        list.push({
          id: bridge.id,
          name: bridge.name,
          kind: 'bridge',
          paired: bridge.paired,
          controllerCount: bridge.controllerCount,
          setupUri: bridge.setupUri,
          mapping: null,
        });
      }
    }

    // Add standalone accessories
    for (const identity of this.standalone.identities.values()) {
      const setup = this.getStandaloneSetupData(identity.id);
      list.push({
        id: identity.id,
        name: identity.name,
        kind: 'standalone',
        paired: identity.pairedControllers.length > 0,
        controllerCount: identity.pairedControllers.length,
        setupUri: setup?.setupUri ?? '',
        mapping: null,
      });
    }

    return list;
  }

  public getDeviceMapping(device: HausDevice): DeviceHapMapping {
    return mapDeviceToHap(device);
  }
}
