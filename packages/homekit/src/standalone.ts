/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HausDevice } from '@haus/core';
import { generateHapPin, generateHapSetupId } from './bridges-manager.js';
import { encodeHomeKitSetupUri } from './setup-payload.js';
import { HomeKitCategory, type HomeKitTxtRecord } from './types.js';
import { guardHomeKitTxtRecord } from './mdns-guard.js';
import { evaluatePublicationRoute } from './publication-graph.js';
import type {
  HomeKitPublicationStorage,
  HomeKitSetupData,
  HomeKitStandaloneIdentity,
} from './publication.js';

export interface StandaloneAccessoryConfig {
  readonly id: string;
  readonly name: string;
  readonly category: HomeKitCategory;
  readonly pin: string; // "XXX-XX-XXX"
  readonly setupId: string; // 4 chars
  readonly username: string; // "XX:XX:XX:XX:XX:XX"
  readonly port?: number;
}

export class HAPStandalone {
  private readonly published = new Map<string, StandaloneAccessoryConfig>();
  private readonly running = new Set<string>();

  public register(config: StandaloneAccessoryConfig): string {
    this.published.set(config.id, config);
    return encodeHomeKitSetupUri({
      pin: config.pin,
      setupId: config.setupId,
      category: config.category,
    });
  }

  public registerDevice(
    device: HausDevice,
    config: Omit<StandaloneAccessoryConfig, 'id' | 'name' | 'category'>,
  ): string {
    const evaluation = evaluatePublicationRoute(device, { standalonePreferred: true });
    if (!evaluation.eligibleForStandalone) {
      if (evaluation.route === 'homekit_controller_import') {
        throw new Error(
          `Cannot publish an accessory imported from HomeKit controller: ${device.id}`,
        );
      }
      if (evaluation.route === 'native_apple_home') {
        throw new Error(`Cannot publish an accessory already native to Apple Home: ${device.id}`);
      }
      throw new Error(`Cannot publish accessory with route ${evaluation.route}: ${device.id}`);
    }

    const fullConfig: StandaloneAccessoryConfig = {
      id: device.id,
      name: device.name,
      category: device.category === 'security' ? HomeKitCategory.IP_CAMERA : HomeKitCategory.OTHER,
      ...config,
    };
    return this.register(fullConfig);
  }

  public getSetupUri(id: string): string | undefined {
    const config = this.published.get(id);
    if (!config) return undefined;
    return encodeHomeKitSetupUri({
      pin: config.pin,
      setupId: config.setupId,
      category: config.category,
    });
  }

  public getTxtRecord(id: string): HomeKitTxtRecord | undefined {
    const config = this.published.get(id);
    if (!config) return undefined;

    const raw: HomeKitTxtRecord = {
      md: config.name,
      pv: '1.1',
      id: config.username,
      'c#': 1,
      's#': 1,
      sf: 1,
      ff: 0,
      ci: config.category,
    };
    return guardHomeKitTxtRecord(raw);
  }

  public async start(id: string): Promise<boolean> {
    if (!this.published.has(id)) return false;
    this.running.add(id);
    return true;
  }

  public async stop(id: string): Promise<boolean> {
    return this.running.delete(id);
  }

  public isRunning(id: string): boolean {
    return this.running.has(id);
  }

  public listPublished(): StandaloneAccessoryConfig[] {
    return Array.from(this.published.values());
  }
}

export class ManagedStandaloneAccessories {
  public readonly identities = new Map<string, HomeKitStandaloneIdentity>();
  public readonly hap = new HAPStandalone();

  constructor(private readonly storage: HomeKitPublicationStorage) {}

  public async load(): Promise<void> {
    const standaloneList = await this.storage.listStandaloneIdentities();
    for (const item of standaloneList) {
      this.identities.set(item.id, item);
      this.hap.register({
        id: item.id,
        name: item.name,
        category: item.category,
        pin: item.pin,
        setupId: item.setupId,
        username: item.username,
        port: item.port,
      });
    }
  }

  public async publishCamera(device: HausDevice, port = 51830): Promise<HomeKitStandaloneIdentity> {
    const existing = this.identities.get(device.id);
    if (existing) return existing;

    const pin = generateHapPin();
    const setupId = generateHapSetupId();
    const macSuffix = Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
    const username = `00:11:22:33:44:${macSuffix}`.toUpperCase();

    const identity: HomeKitStandaloneIdentity = {
      id: device.id,
      name: device.name,
      category: HomeKitCategory.IP_CAMERA,
      username,
      pin,
      setupId,
      port,
      configNumber: 1,
      pairedControllers: [],
    };

    this.hap.registerDevice(device, { pin, setupId, username, port });
    this.identities.set(device.id, identity);
    await this.storage.saveStandaloneIdentity(identity);
    return identity;
  }

  public async unpublish(id: string): Promise<boolean> {
    await this.hap.stop(id);
    const deleted = this.identities.delete(id);
    if (deleted) {
      await this.storage.deleteStandaloneIdentity(id);
    }
    return deleted;
  }

  public getSetupData(id: string): HomeKitSetupData | null {
    const identity = this.identities.get(id);
    if (!identity) return null;

    const setupUri = encodeHomeKitSetupUri({
      pin: identity.pin,
      setupId: identity.setupId,
      category: identity.category,
    });

    return {
      id: identity.id,
      name: identity.name,
      username: identity.username,
      pin: identity.pin,
      setupId: identity.setupId,
      setupUri,
      paired: identity.pairedControllers.length > 0,
      controllerCount: identity.pairedControllers.length,
      category: identity.category,
    };
  }

  public async resetPairing(id: string): Promise<HomeKitSetupData> {
    const identity = this.identities.get(id);
    if (!identity) {
      throw new Error(`Standalone accessory not found: ${id}`);
    }

    const updated: HomeKitStandaloneIdentity = {
      ...identity,
      pin: generateHapPin(),
      setupId: generateHapSetupId(),
      configNumber: identity.configNumber + 1,
      pairedControllers: [],
    };

    this.identities.set(id, updated);
    await this.storage.saveStandaloneIdentity(updated);

    this.hap.register({
      id: updated.id,
      name: updated.name,
      category: updated.category,
      pin: updated.pin,
      setupId: updated.setupId,
      username: updated.username,
      port: updated.port,
    });

    const setupData = this.getSetupData(id);
    if (!setupData) throw new Error(`Failed to generate setup data for ${id}`);
    return setupData;
  }

  public async reauthorize(
    id: string,
    allowedControllerIds: readonly string[],
  ): Promise<HomeKitStandaloneIdentity> {
    const identity = this.identities.get(id);
    if (!identity) {
      throw new Error(`Standalone accessory not found: ${id}`);
    }

    const allowedSet = new Set(allowedControllerIds);
    const updated: HomeKitStandaloneIdentity = {
      ...identity,
      pairedControllers: identity.pairedControllers.filter((c) => allowedSet.has(c.id)),
    };

    this.identities.set(id, updated);
    await this.storage.saveStandaloneIdentity(updated);
    return updated;
  }
}
