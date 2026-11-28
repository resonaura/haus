/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ManagementPort } from './config-editor.js';

export interface BridgeSuggestionDevice {
  readonly id: string;
  readonly name: string;
}

export interface BridgeSuggestion {
  readonly name: string;
  readonly devices: readonly BridgeSuggestionDevice[];
}

export interface HomeKitBridgeDeviceSummary {
  readonly id: string;
  readonly name: string;
  readonly serviceType?: string;
}

export interface HomeKitBridgeSummary {
  readonly id: string;
  readonly name: string;
  readonly username: string;
  readonly pin: string;
  readonly setupId: string;
  readonly setupUri: string;
  readonly port: number;
  readonly paired: boolean;
  readonly controllerCount: number;
  readonly devices: readonly HomeKitBridgeDeviceSummary[];
}

export interface EligibleBridgeDevice {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly roomId?: string;
  readonly serviceType: string;
  readonly characteristicCount: number;
  readonly bridgedByBridgeId?: string;
}

export interface HomeKitBridgesWorkspace {
  readonly bridges: readonly HomeKitBridgeSummary[];
  readonly eligibleDevices: readonly EligibleBridgeDevice[];
  readonly suggestions: readonly BridgeSuggestion[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSuggestedDevice(value: unknown): value is BridgeSuggestionDevice {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string';
}

function isSuggestion(value: unknown): value is BridgeSuggestion {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    Array.isArray(value.devices) &&
    value.devices.every(isSuggestedDevice)
  );
}

export function parseBridgeSummary(value: unknown): HomeKitBridgeSummary | undefined {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.pin !== 'string' ||
    typeof value.setupId !== 'string' ||
    typeof value.setupUri !== 'string'
  ) {
    return undefined;
  }
  const rawDevices = Array.isArray(value.devices) ? value.devices : [];
  const devices: HomeKitBridgeDeviceSummary[] = rawDevices.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string') {
      return [];
    }
    return [
      {
        id: entry.id,
        name: entry.name,
        serviceType: typeof entry.serviceType === 'string' ? entry.serviceType : undefined,
      },
    ];
  });
  return {
    id: value.id,
    name: value.name,
    username: typeof value.username === 'string' ? value.username : '00:11:22:33:44:55',
    pin: value.pin,
    setupId: value.setupId,
    setupUri: value.setupUri,
    port: typeof value.port === 'number' && Number.isFinite(value.port) ? value.port : 51826,
    paired: value.paired === true,
    controllerCount:
      typeof value.controllerCount === 'number' && Number.isFinite(value.controllerCount)
        ? value.controllerCount
        : 0,
    devices,
  };
}

function parseEligibleDevice(value: unknown): EligibleBridgeDevice | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') {
    return undefined;
  }
  return {
    id: value.id,
    name: value.name,
    category: typeof value.category === 'string' ? value.category : 'other',
    roomId: typeof value.roomId === 'string' ? value.roomId : undefined,
    serviceType: typeof value.serviceType === 'string' ? value.serviceType : 'Accessory',
    characteristicCount:
      typeof value.characteristicCount === 'number' ? value.characteristicCount : 1,
    bridgedByBridgeId:
      typeof value.bridgedByBridgeId === 'string' ? value.bridgedByBridgeId : undefined,
  };
}

export function parseBridgeSuggestionsResponse(value: unknown): BridgeSuggestion[] {
  if (
    !isRecord(value) ||
    !Array.isArray(value.suggestions) ||
    !value.suggestions.every(isSuggestion)
  ) {
    throw new Error('invalid_bridge_suggestions');
  }
  return value.suggestions.map((group) => ({
    name: group.name,
    devices: group.devices.map((device) => ({ id: device.id, name: device.name })),
  }));
}

export function parseHomeKitBridgesWorkspace(value: unknown): HomeKitBridgesWorkspace {
  if (!isRecord(value) || !Array.isArray(value.bridges) || !Array.isArray(value.suggestions)) {
    throw new Error('invalid_bridges_workspace');
  }
  const bridges = value.bridges.flatMap((entry) => {
    const parsed = parseBridgeSummary(entry);
    return parsed ? [parsed] : [];
  });
  const eligibleDevices = Array.isArray(value.eligibleDevices)
    ? value.eligibleDevices.flatMap((entry) => {
        const parsed = parseEligibleDevice(entry);
        return parsed ? [parsed] : [];
      })
    : [];
  const suggestions = parseBridgeSuggestionsResponse(value);
  return { bridges, eligibleDevices, suggestions };
}

export async function fetchBridgeSuggestions(port: ManagementPort): Promise<BridgeSuggestion[]> {
  const response = await port.management({
    method: 'GET',
    path: 'homekit/bridge/suggestions',
  });
  return parseBridgeSuggestionsResponse(response);
}

export async function fetchHomeKitBridgesWorkspace(
  port: ManagementPort,
): Promise<HomeKitBridgesWorkspace> {
  try {
    const response = await port.management({ method: 'GET', path: 'homekit/bridges' });
    return parseHomeKitBridgesWorkspace(response);
  } catch {
    const [legacyBridgeRaw, suggestions] = await Promise.all([
      port.management({ method: 'GET', path: 'homekit/bridge' }).catch(() => null),
      fetchBridgeSuggestions(port),
    ]);
    const bridges: HomeKitBridgeSummary[] = [];
    if (isRecord(legacyBridgeRaw) && isRecord(legacyBridgeRaw.bridge)) {
      const legacyDevices = Array.isArray(legacyBridgeRaw.devices) ? legacyBridgeRaw.devices : [];
      const parsed = parseBridgeSummary({
        ...legacyBridgeRaw.bridge,
        devices: legacyDevices,
      });
      if (parsed && (parsed.devices.length > 0 || parsed.paired)) {
        bridges.push(parsed);
      }
    }
    const eligibleDevices: EligibleBridgeDevice[] = suggestions.flatMap((group) =>
      group.devices.map((dev) => ({
        id: dev.id,
        name: dev.name,
        category: group.name.toLowerCase(),
        serviceType: group.name,
        characteristicCount: 1,
      })),
    );
    return { bridges, eligibleDevices, suggestions };
  }
}

export async function createHomeKitBridge(
  port: ManagementPort,
  input: { readonly name: string; readonly deviceIds: readonly string[] },
): Promise<HomeKitBridgeSummary> {
  const res = await port.management({
    method: 'POST',
    path: 'homekit/bridges',
    data: { name: input.name, deviceIds: [...input.deviceIds] },
  });
  const bridge = isRecord(res) ? parseBridgeSummary(res.bridge) : undefined;
  if (!bridge) throw new Error('The Hub returned an invalid bridge payload.');
  return bridge;
}

export async function updateHomeKitBridge(
  port: ManagementPort,
  bridgeId: string,
  patch: { readonly name?: string; readonly deviceIds?: readonly string[] },
): Promise<HomeKitBridgeSummary> {
  const res = await port.management({
    method: 'PATCH',
    path: `homekit/bridges/${encodeURIComponent(bridgeId)}`,
    data: {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.deviceIds !== undefined ? { deviceIds: [...patch.deviceIds] } : {}),
    },
  });
  const bridge = isRecord(res) ? parseBridgeSummary(res.bridge) : undefined;
  if (!bridge) throw new Error('The Hub returned an invalid bridge payload.');
  return bridge;
}

export async function resetHomeKitBridge(
  port: ManagementPort,
  bridgeId: string,
): Promise<HomeKitBridgeSummary> {
  const res = await port.management({
    method: 'POST',
    path: `homekit/bridges/${encodeURIComponent(bridgeId)}/reset`,
  });
  const bridge = isRecord(res) ? parseBridgeSummary(res.bridge) : undefined;
  if (!bridge) throw new Error('The Hub returned an invalid bridge payload.');
  return bridge;
}

export async function deleteHomeKitBridge(
  port: ManagementPort,
  bridgeId: string,
): Promise<boolean> {
  const res = await port.management({
    method: 'DELETE',
    path: `homekit/bridges/${encodeURIComponent(bridgeId)}`,
  });
  return isRecord(res) && res.removed === true;
}

export function buildDemoBridgeSuggestions(): BridgeSuggestion[] {
  return [
    {
      name: 'Lighting',
      devices: [
        { id: 'light.living_floor', name: 'Floor Lamp' },
        { id: 'light.hall_pendant', name: 'Hall Pendant' },
        { id: 'light.kitchen_strip', name: 'Counter Strip' },
      ],
    },
    {
      name: 'Climate & Shades',
      devices: [
        { id: 'climate.living_thermostat', name: 'Main Thermostat' },
        { id: 'cover.bedroom_shades', name: 'Bedroom Shades' },
      ],
    },
  ];
}

export function buildDemoBridgesWorkspace(
  currentBridges: readonly HomeKitBridgeSummary[] = [],
): HomeKitBridgesWorkspace {
  const baseDevices: EligibleBridgeDevice[] = [
    {
      id: 'light.living_floor',
      name: 'Floor Lamp',
      category: 'lighting',
      serviceType: 'Lightbulb',
      characteristicCount: 3,
    },
    {
      id: 'light.hall_pendant',
      name: 'Hall Pendant',
      category: 'lighting',
      serviceType: 'Lightbulb',
      characteristicCount: 2,
    },
    {
      id: 'light.kitchen_strip',
      name: 'Counter Strip',
      category: 'lighting',
      serviceType: 'Lightbulb',
      characteristicCount: 3,
    },
    {
      id: 'climate.living_thermostat',
      name: 'Main Thermostat',
      category: 'climate',
      serviceType: 'Thermostat',
      characteristicCount: 2,
    },
    {
      id: 'cover.bedroom_shades',
      name: 'Bedroom Shades',
      category: 'covers',
      serviceType: 'WindowCovering',
      characteristicCount: 2,
    },
    {
      id: 'lock.front_door',
      name: 'Front Door Lock',
      category: 'security',
      serviceType: 'LockMechanism',
      characteristicCount: 2,
    },
  ];

  const ownerByDevice = new Map<string, string>();
  for (const bridge of currentBridges) {
    for (const dev of bridge.devices) ownerByDevice.set(dev.id, bridge.id);
  }

  const eligibleDevices = baseDevices.map((dev) => ({
    ...dev,
    bridgedByBridgeId: ownerByDevice.get(dev.id),
  }));

  const suggestions = buildDemoBridgeSuggestions()
    .map((group) => ({
      name: group.name,
      devices: group.devices.filter((dev) => !ownerByDevice.has(dev.id)),
    }))
    .filter((group) => group.devices.length >= 2);

  return { bridges: currentBridges, eligibleDevices, suggestions };
}
