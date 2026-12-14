/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Canonical Haus capability registry (Phase 78 §49.2).
 *
 * Every Hub, client and firmware image names features with these identifiers. TypeScript,
 * C and C++ representations are generated from this table by `packages/native/tools/caps.ts`;
 * nothing else may define a parallel capability enum.
 *
 * Rules:
 * - `code` is a stable wire identifier: append new rows with the next free code, never reuse or
 *   renumber one. Retire a row by moving its code to `RETIRED_CAPABILITY_CODES`.
 * - `weight` is the resource class the capability needs, not a product gate:
 *   `control` fits a microcontroller hub, `compute` needs a general-purpose OS (Python, Docker,
 *   time-series storage), `media` needs audio/video processing.
 * - `requires` lists capabilities that must be usable for this one to be usable.
 * - This file holds data only and imports nothing, so build tools can load it directly.
 */

export const CAPABILITY_SCHEMA = 'haus.capabilities.v1';
export const CAPABILITY_SCHEMA_VERSION = 1;

export type CapabilityWeight = 'control' | 'compute' | 'media';

type Row = readonly [
  code: number,
  id: string,
  weight: CapabilityWeight,
  requires: readonly string[],
  title: string,
];

const rows = [
  [1, 'hub.core', 'control', [], 'Local Hub runtime, identity and API'],
  [2, 'hub.storage', 'control', ['hub.core'], 'Persistent configuration storage'],
  [3, 'hub.history', 'control', ['hub.storage'], 'Device state history journal'],
  [4, 'hub.statistics', 'compute', ['hub.history'], 'Aggregated statistics and charts'],
  [5, 'hub.backup', 'control', ['hub.storage'], 'Backup and restore'],
  [6, 'hub.cluster', 'control', ['hub.core'], 'Cluster membership'],
  [7, 'hub.cluster.coordinator', 'control', ['hub.cluster'], 'Cluster coordinator role'],
  [
    8,
    'hub.cluster.storageProvider',
    'compute',
    ['hub.cluster', 'hub.history'],
    'Cluster history storage provider',
  ],
  [9, 'hub.live', 'control', ['hub.core'], 'Live state updates and deltas'],
  [10, 'hub.preferences', 'control', ['hub.storage'], 'Shared preferences'],
  [11, 'home.rooms', 'control', ['hub.storage'], 'Rooms'],
  [12, 'home.groups', 'control', ['hub.storage'], 'Device groups'],
  [13, 'home.scenes', 'control', ['hub.storage'], 'Scenes'],
  [14, 'home.scripts', 'control', ['hub.storage'], 'Scripts'],
  [15, 'home.adaptiveLighting', 'control', ['automation.schedule'], 'Adaptive lighting'],
  [16, 'automation.execute', 'control', ['hub.storage'], 'Local automation execution'],
  [17, 'automation.schedule', 'control', ['automation.execute'], 'Time-based schedules'],
  [18, 'device.discovery', 'control', ['hub.core'], 'Local device discovery'],
  [19, 'device.commissioning', 'control', ['device.discovery'], 'Device onboarding'],
  [20, 'protocol.matter.controller', 'control', ['device.commissioning'], 'Matter controller'],
  [21, 'protocol.matter.bridge', 'control', ['hub.core'], 'Matter bridge publication'],
  [22, 'protocol.homekit.ip', 'control', ['device.commissioning'], 'HomeKit accessories over IP'],
  [
    23,
    'protocol.homekit.ble',
    'control',
    ['radio.bluetooth'],
    'HomeKit accessories over Bluetooth LE',
  ],
  [24, 'protocol.homekit.bridge', 'control', ['hub.core'], 'HomeKit bridge publication'],
  [25, 'protocol.zigbee', 'control', ['radio.zigbee'], 'Zigbee coordinator'],
  [26, 'protocol.thread', 'control', ['radio.thread'], 'Thread network participation'],
  [27, 'protocol.thread.borderRouter', 'control', ['protocol.thread'], 'Thread border router'],
  [28, 'protocol.mqtt.client', 'control', ['hub.core'], 'MQTT client and discovery'],
  [29, 'protocol.mqtt.broker', 'compute', ['hub.core'], 'Embedded MQTT broker'],
  [30, 'integration.esphome', 'control', ['device.discovery'], 'ESPHome native API devices'],
  [31, 'integration.native', 'control', ['device.discovery'], 'Built-in native LAN integrations'],
  [32, 'integration.kitsune.lite', 'control', ['hub.core'], 'Declarative Kitsune drivers'],
  [
    33,
    'integration.kitsune.wasm',
    'control',
    ['integration.kitsune.lite'],
    'Sandboxed WebAssembly drivers',
  ],
  [
    34,
    'integration.kitsune.full',
    'compute',
    ['hub.core'],
    'Home Assistant and HACS compatibility runtime',
  ],
  [35, 'integration.clientAssisted', 'control', ['hub.core'], 'Client-assisted integration jobs'],
  [36, 'integration.apps', 'compute', ['hub.core'], 'Container apps and add-ons'],
  [37, 'radio.wifi', 'control', [], 'Wi-Fi'],
  [38, 'radio.bluetooth', 'control', [], 'Bluetooth LE radio'],
  [39, 'radio.zigbee', 'control', [], 'IEEE 802.15.4 Zigbee radio'],
  [40, 'radio.thread', 'control', [], 'IEEE 802.15.4 Thread radio'],
  [41, 'remote.ir.receive', 'control', ['hub.core'], 'Infrared receive through IR nodes'],
  [42, 'remote.ir.transmit', 'control', ['hub.core'], 'Infrared transmit through IR nodes'],
  [43, 'remote.ir.learn', 'control', ['remote.ir.receive'], 'Infrared code learning'],
  [44, 'media.playback.control', 'control', ['hub.core'], 'Media player control'],
  [45, 'media.airplay.sender', 'media', ['media.audio.stream'], 'AirPlay sender'],
  [46, 'media.airplay.receiver', 'media', ['media.audio.stream'], 'AirPlay receiver'],
  [47, 'media.chromecast.sender', 'media', ['media.audio.stream'], 'Google Cast sender'],
  [48, 'media.chromecast.receiver', 'media', ['media.audio.stream'], 'Google Cast receiver'],
  [49, 'media.audio.stream', 'media', ['hub.core'], 'Audio streaming and encoding'],
  [50, 'media.audio.route', 'media', ['media.audio.stream'], 'Audio routing'],
  [51, 'media.audio.calibration', 'media', ['media.audio.route'], 'Acoustic calibration'],
  [52, 'media.multiroom', 'media', ['media.audio.route'], 'Synchronized multiroom audio'],
  [53, 'media.intercom', 'media', ['media.audio.stream'], 'Intercom and talkback'],
  [54, 'camera.discovery', 'media', ['device.discovery'], 'Camera discovery'],
  [55, 'camera.live', 'media', ['camera.discovery'], 'Live camera view'],
  [56, 'camera.recording', 'media', ['camera.live'], 'Camera recording'],
  [57, 'camera.nvr', 'media', ['camera.recording', 'hub.history'], 'Network video recorder'],
  [58, 'camera.ai', 'media', ['camera.live'], 'Camera activity detection'],
  [59, 'system.ota', 'control', ['hub.core'], 'Signed over-the-air updates'],
  [60, 'system.recovery', 'control', ['hub.core'], 'Recovery image'],
  [61, 'system.diagnostics', 'control', ['hub.core'], 'Diagnostics'],
  [62, 'system.terminal', 'compute', ['hub.core'], 'Host terminal'],
  [63, 'system.telemetry', 'control', ['hub.core'], 'Host resource telemetry'],
  [64, 'security.clientPairing', 'control', ['hub.core'], 'Client pairing with approval'],
  [65, 'security.pqPairing', 'control', ['security.clientPairing'], 'Post-quantum hybrid pairing'],
  [66, 'camera.talkback', 'media', ['camera.live'], 'Camera two-way audio'],
  [
    67,
    'camera.homekit',
    'media',
    ['camera.live', 'protocol.homekit.bridge'],
    'Camera publication to Apple Home',
  ],
  [
    68,
    'media.bluetoothAudio',
    'media',
    ['radio.bluetooth', 'media.audio.stream'],
    'Bluetooth audio output and receiver',
  ],
  [69, 'media.systemAudioCapture', 'media', ['media.audio.stream'], 'Desktop system audio capture'],
  [70, 'system.repairs', 'control', ['hub.core'], 'Repair issues and fix flows'],
  [71, 'system.updates', 'control', ['hub.core'], 'Hub, integration and app update management'],
  [72, 'home.import', 'control', ['hub.storage'], 'Import from Home Assistant'],
] as const satisfies readonly Row[];

export type CapabilityId = (typeof rows)[number][1];

export interface CapabilityDefinition {
  readonly code: number;
  readonly id: CapabilityId;
  readonly weight: CapabilityWeight;
  readonly requires: readonly CapabilityId[];
  readonly title: string;
}

/** Codes that belonged to removed capabilities. They are never assigned again. */
export const RETIRED_CAPABILITY_CODES: readonly number[] = [];

export const CAPABILITY_REGISTRY: readonly CapabilityDefinition[] = rows.map(
  ([code, id, weight, requires, title]) => ({
    code,
    id,
    weight,
    requires: requires as readonly CapabilityId[],
    title,
  }),
);

export const CAPABILITY_IDS: readonly CapabilityId[] = CAPABILITY_REGISTRY.map((entry) => entry.id);

const byId = new Map<string, CapabilityDefinition>(CAPABILITY_REGISTRY.map((e) => [e.id, e]));
const byCode = new Map<number, CapabilityDefinition>(CAPABILITY_REGISTRY.map((e) => [e.code, e]));

export const MAX_CAPABILITY_CODE = CAPABILITY_REGISTRY.reduce((max, e) => Math.max(max, e.code), 0);

export function isCapabilityId(value: unknown): value is CapabilityId {
  return typeof value === 'string' && byId.has(value);
}

export function capabilityDefinition(id: CapabilityId): CapabilityDefinition {
  const found = byId.get(id);
  if (!found) throw new Error(`Unknown capability: ${id}`);
  return found;
}

export function capabilityByCode(code: number): CapabilityDefinition | undefined {
  return byCode.get(code);
}

/**
 * Check the registry's own invariants. Build tools call this before generating native headers,
 * and the core test suite calls it on every run.
 */
export function validateCapabilityRegistry(
  registry: readonly CapabilityDefinition[] = CAPABILITY_REGISTRY,
  retired: readonly number[] = RETIRED_CAPABILITY_CODES,
): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const codes = new Set<number>();
  const retiredCodes = new Set(retired);
  const idPattern = /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/;
  for (const entry of registry) {
    if (!idPattern.test(entry.id) || entry.id.length > 64) errors.push(`bad id ${entry.id}`);
    if (!Number.isInteger(entry.code) || entry.code < 1 || entry.code > 0xffff)
      errors.push(`bad code ${entry.code} for ${entry.id}`);
    if (ids.has(entry.id)) errors.push(`duplicate id ${entry.id}`);
    if (codes.has(entry.code)) errors.push(`duplicate code ${entry.code}`);
    if (retiredCodes.has(entry.code)) errors.push(`retired code ${entry.code} reused`);
    ids.add(entry.id);
    codes.add(entry.code);
  }
  for (const entry of registry) {
    for (const dependency of entry.requires) {
      if (!ids.has(dependency)) errors.push(`${entry.id} requires unknown ${dependency}`);
      if (dependency === entry.id) errors.push(`${entry.id} requires itself`);
    }
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const lookup = new Map<string, CapabilityDefinition>(registry.map((e) => [e.id, e]));
  const visit = (id: string, path: string[]): void => {
    if (done.has(id)) return;
    if (visiting.has(id)) {
      errors.push(`dependency cycle ${[...path, id].join(' -> ')}`);
      return;
    }
    visiting.add(id);
    for (const dependency of lookup.get(id)?.requires ?? []) visit(dependency, [...path, id]);
    visiting.delete(id);
    done.add(id);
  };
  for (const entry of registry) visit(entry.id, []);
  return errors;
}
