/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomBytes, randomInt } from 'node:crypto';
import type { HausDevice } from '@haus/core';
import { HAPBridge, type BridgedAccessorySummary } from './bridge.js';
import {
  auditPublicationGraph,
  evaluatePublicationRoute,
  type PublicationGraphAuditReport,
} from './publication-graph.js';
import { HomeKitCategory } from './types.js';
import type { HomeKitBridgeIdentity, HomeKitPublicationStorage } from './publication.js';

export interface HomeKitBridgeOverview {
  readonly id: string;
  readonly name: string;
  readonly username: string;
  readonly pin: string;
  readonly setupId: string;
  readonly setupUri: string;
  readonly port: number;
  readonly paired: boolean;
  readonly controllerCount: number;
  readonly category: HomeKitCategory;
  readonly devices: readonly BridgedAccessorySummary[];
}

interface ManagedBridgeEntry {
  identity: HomeKitBridgeIdentity;
  hapBridge: HAPBridge;
  devices: Map<string, HausDevice>;
}

export function generateHapPin(): string {
  let pin = '';
  do {
    pin = String(randomInt(0, 100_000_000)).padStart(8, '0');
  } while (/^(\d)\1{7}$/.test(pin) || pin === '12345678' || pin === '87654321');
  return `${pin.slice(0, 3)}-${pin.slice(3, 5)}-${pin.slice(5, 8)}`;
}

export function generateHapSetupId(): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let result = '';
  for (let i = 0; i < 4; i++) {
    result += chars[randomInt(0, chars.length)];
  }
  return result;
}

export function generateHapUsername(usedUsernames: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const bytes = randomBytes(6);
    bytes[0] = (bytes[0]! | 0x02) & 0xfe;
    const candidate = [...bytes]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(':')
      .toUpperCase();
    if (!usedUsernames.has(candidate)) return candidate;
  }
  throw new Error('Could not allocate unique HomeKit bridge MAC address');
}

function summarizeBridge(entry: ManagedBridgeEntry): HomeKitBridgeOverview {
  const devices: BridgedAccessorySummary[] = [];
  for (const device of entry.devices.values()) {
    devices.push({
      id: device.id,
      name: device.name,
      category: HomeKitCategory.OTHER,
      serviceType: device.category,
    });
  }
  return {
    id: entry.identity.id,
    name: entry.identity.name,
    username: entry.identity.username,
    pin: entry.identity.pin,
    setupId: entry.identity.setupId,
    setupUri: entry.hapBridge.setupUri,
    port: entry.identity.port,
    paired: entry.identity.pairedControllers.length > 0,
    controllerCount: entry.identity.pairedControllers.length,
    category: HomeKitCategory.BRIDGE,
    devices,
  };
}

function slugifyBridgeId(name: string, existingIds: ReadonlySet<string>): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'bridge';
  const rootId = `haus-bridge-${base}`;
  if (!existingIds.has(rootId)) return rootId;
  for (let idx = 2; idx < 1000; idx++) {
    const next = `${rootId}-${idx}`;
    if (!existingIds.has(next)) return next;
  }
  return `${rootId}-${Date.now()}`;
}

export class ManagedHomeKitBridges {
  private readonly entries = new Map<string, ManagedBridgeEntry>();

  constructor(
    private readonly storage: HomeKitPublicationStorage,
    private readonly getStandaloneIds: () => ReadonlySet<string>,
    private readonly getUsedPorts: () => ReadonlySet<number>,
  ) {}

  public registerEntry(
    identity: HomeKitBridgeIdentity,
    hapBridge: HAPBridge,
    devices: Map<string, HausDevice>,
  ): void {
    this.entries.set(identity.id, { identity, hapBridge, devices });
  }

  public getEntry(id: string): ManagedBridgeEntry | undefined {
    return this.entries.get(id);
  }

  public allEntries(): IterableIterator<ManagedBridgeEntry> {
    return this.entries.values();
  }

  public listActiveBridges(): readonly HomeKitBridgeOverview[] {
    const list: HomeKitBridgeOverview[] = [];
    for (const entry of this.entries.values()) {
      const isDefaultEmpty =
        entry.identity.id === 'haus-bridge' &&
        !entry.identity.userCreated &&
        entry.devices.size === 0 &&
        entry.identity.pairedControllers.length === 0;
      if (isDefaultEmpty) continue;
      list.push(summarizeBridge(entry));
    }
    return list;
  }

  public getBridgeOverview(id: string): HomeKitBridgeOverview | null {
    const entry = this.entries.get(id);
    return entry ? summarizeBridge(entry) : null;
  }

  public findBridgeIdForDevice(deviceId: string): string | undefined {
    for (const entry of this.entries.values()) {
      if (entry.devices.has(deviceId)) return entry.identity.id;
    }
    return undefined;
  }

  public async loadExtraBridges(
    resolveDevice?: (id: string) => Promise<HausDevice | null> | HausDevice | null,
  ): Promise<void> {
    if (resolveDevice) {
      const defaultEntry = this.entries.get('haus-bridge');
      if (defaultEntry && this.storage.getBridgeDeviceIds) {
        const savedIds = await this.storage.getBridgeDeviceIds('haus-bridge');
        for (const devId of savedIds) {
          const device = await resolveDevice(devId);
          if (device && evaluatePublicationRoute(device).eligibleForBridge) {
            await defaultEntry.hapBridge.addDevice(device);
            defaultEntry.devices.set(device.id, device);
          }
        }
      }
    }

    if (!this.storage.listBridgeIdentities) return;
    const allIdentities = await this.storage.listBridgeIdentities();
    for (const identity of allIdentities) {
      if (identity.id === 'haus-bridge' || this.entries.has(identity.id)) continue;
      const hapBridge = new HAPBridge({
        name: identity.name,
        pin: identity.pin,
        setupId: identity.setupId,
        username: identity.username,
        port: identity.port,
      });
      await hapBridge.start();
      const devices = new Map<string, HausDevice>();
      if (resolveDevice && this.storage.getBridgeDeviceIds) {
        const savedIds = await this.storage.getBridgeDeviceIds(identity.id);
        for (const devId of savedIds) {
          const device = await resolveDevice(devId);
          if (device && evaluatePublicationRoute(device).eligibleForBridge) {
            await hapBridge.addDevice(device);
            devices.set(device.id, device);
          }
        }
      }
      this.entries.set(identity.id, { identity, hapBridge, devices });
    }
  }

  public async createBridge(input: {
    readonly name: string;
    readonly devices?: readonly HausDevice[];
    readonly port?: number;
  }): Promise<HomeKitBridgeOverview> {
    const cleanName = input.name.trim();
    if (!cleanName || cleanName.length > 64) {
      throw new Error('Bridge name must be between 1 and 64 characters.');
    }

    const devices = input.devices ?? [];
    if (devices.length > 0) {
      const report = this.auditDevicesForBridge(undefined, devices);
      if (!report.valid) {
        throw new Error(report.violations[0]?.message ?? 'Selected devices cannot be bridged.');
      }
    }

    const usedIds = new Set(this.entries.keys());
    const usedUsernames = new Set([...this.entries.values()].map((e) => e.identity.username));
    const usedPorts = new Set<number>([
      ...this.getUsedPorts(),
      ...[...this.entries.values()].map((e) => e.identity.port),
    ]);
    let port = input.port ?? 51827;
    while (usedPorts.has(port)) port++;

    const id = slugifyBridgeId(cleanName, usedIds);
    const identity: HomeKitBridgeIdentity = {
      id,
      name: cleanName,
      username: generateHapUsername(usedUsernames),
      pin: generateHapPin(),
      setupId: generateHapSetupId(),
      port,
      configNumber: 1,
      pairedControllers: [],
      userCreated: true,
    };

    const hapBridge = new HAPBridge({
      name: identity.name,
      pin: identity.pin,
      setupId: identity.setupId,
      username: identity.username,
      port: identity.port,
    });
    await hapBridge.start();

    const deviceMap = new Map<string, HausDevice>();
    for (const device of devices) {
      await this.detachDeviceFromOtherBridges(id, device.id);
      if (evaluatePublicationRoute(device).eligibleForBridge) {
        await hapBridge.addDevice(device);
        deviceMap.set(device.id, device);
      }
    }

    const entry: ManagedBridgeEntry = { identity, hapBridge, devices: deviceMap };
    this.entries.set(id, entry);
    await this.storage.saveBridgeIdentity(identity);
    await this.storage.saveBridgeDeviceIds?.(id, [...deviceMap.keys()]);
    return summarizeBridge(entry);
  }

  public async updateBridge(
    bridgeId: string,
    patch: { readonly name?: string; readonly devices?: readonly HausDevice[] },
  ): Promise<HomeKitBridgeOverview> {
    const entry = this.entries.get(bridgeId);
    if (!entry) throw new Error(`Bridge not found: ${bridgeId}`);

    let nextName = entry.identity.name;
    if (patch.name !== undefined) {
      nextName = patch.name.trim();
      if (!nextName || nextName.length > 64) {
        throw new Error('Bridge name must be between 1 and 64 characters.');
      }
    }

    if (patch.devices !== undefined) {
      const report = this.auditDevicesForBridge(bridgeId, patch.devices);
      if (!report.valid) {
        throw new Error(report.violations[0]?.message ?? 'Selected devices cannot be bridged.');
      }
    }

    const nameChanged = nextName !== entry.identity.name;
    const nextDevices = patch.devices ? [...patch.devices] : [...entry.devices.values()];

    if (nameChanged) {
      await entry.hapBridge.stop();
      entry.hapBridge = new HAPBridge({
        name: nextName,
        pin: entry.identity.pin,
        setupId: entry.identity.setupId,
        username: entry.identity.username,
        port: entry.identity.port,
      });
      await entry.hapBridge.start();
      entry.devices.clear();
    } else if (patch.devices !== undefined) {
      for (const existingId of Array.from(entry.devices.keys())) {
        entry.hapBridge.removeDevice(existingId);
        entry.devices.delete(existingId);
      }
    }

    if (nameChanged || patch.devices !== undefined) {
      for (const device of nextDevices) {
        await this.detachDeviceFromOtherBridges(bridgeId, device.id);
        if (evaluatePublicationRoute(device).eligibleForBridge) {
          await entry.hapBridge.addDevice(device);
          entry.devices.set(device.id, device);
        }
      }
    }

    entry.identity = {
      ...entry.identity,
      name: nextName,
      configNumber: entry.identity.configNumber + 1,
      userCreated: true,
    };
    await this.storage.saveBridgeIdentity(entry.identity);
    await this.storage.saveBridgeDeviceIds?.(bridgeId, [...entry.devices.keys()]);
    return summarizeBridge(entry);
  }

  public async resetBridgePairing(bridgeId: string): Promise<HomeKitBridgeOverview> {
    const entry = this.entries.get(bridgeId);
    if (!entry) throw new Error(`Bridge not found: ${bridgeId}`);

    await entry.hapBridge.stop();
    entry.identity = {
      ...entry.identity,
      pin: generateHapPin(),
      setupId: generateHapSetupId(),
      configNumber: entry.identity.configNumber + 1,
      pairedControllers: [],
    };
    entry.hapBridge = new HAPBridge({
      name: entry.identity.name,
      pin: entry.identity.pin,
      setupId: entry.identity.setupId,
      username: entry.identity.username,
      port: entry.identity.port,
    });
    await entry.hapBridge.start();
    for (const device of entry.devices.values()) {
      await entry.hapBridge.addDevice(device);
    }
    await this.storage.saveBridgeIdentity(entry.identity);
    return summarizeBridge(entry);
  }

  public async deleteBridge(bridgeId: string): Promise<boolean> {
    const entry = this.entries.get(bridgeId);
    if (!entry) return false;

    if (bridgeId === 'haus-bridge') {
      const hadActiveState =
        Boolean(entry.identity.userCreated) ||
        entry.devices.size > 0 ||
        entry.identity.pairedControllers.length > 0;
      for (const existingId of Array.from(entry.devices.keys())) {
        entry.hapBridge.removeDevice(existingId);
        entry.devices.delete(existingId);
      }
      entry.identity = {
        ...entry.identity,
        pin: generateHapPin(),
        setupId: generateHapSetupId(),
        configNumber: entry.identity.configNumber + 1,
        pairedControllers: [],
        userCreated: false,
      };
      await this.storage.saveBridgeIdentity(entry.identity);
      await this.storage.deleteBridgeDeviceIds?.('haus-bridge');
      return hadActiveState;
    }

    await entry.hapBridge.stop();
    this.entries.delete(bridgeId);
    await this.storage.deleteBridgeIdentity?.(bridgeId);
    await this.storage.deleteBridgeDeviceIds?.(bridgeId);
    return true;
  }

  private auditDevicesForBridge(
    _bridgeId: string | undefined,
    devices: readonly HausDevice[],
  ): PublicationGraphAuditReport {
    return auditPublicationGraph(devices, {
      bridgeDeviceIds: new Set(devices.map((d) => d.id)),
      standaloneDeviceIds: this.getStandaloneIds(),
    });
  }

  private async detachDeviceFromOtherBridges(
    targetBridgeId: string,
    deviceId: string,
  ): Promise<void> {
    for (const other of this.entries.values()) {
      if (other.identity.id === targetBridgeId || !other.devices.has(deviceId)) continue;
      other.hapBridge.removeDevice(deviceId);
      other.devices.delete(deviceId);
      other.identity = {
        ...other.identity,
        configNumber: other.identity.configNumber + 1,
      };
      await this.storage.saveBridgeIdentity(other.identity);
      await this.storage.saveBridgeDeviceIds?.(other.identity.id, [...other.devices.keys()]);
    }
  }
}
