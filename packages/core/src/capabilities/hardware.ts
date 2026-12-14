/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Type-only imports keep this file loadable by Node's type stripping (packages/native/tools).
import type { CapabilityDefinition, CapabilityId } from './registry.js';

export type HubRadio = 'wifi' | 'bluetooth' | 'zigbee' | 'thread';

/** Physical facts about the Hub that decide what it can run, independent of its product name. */
export interface HubHardware {
  /** `mcu`: microcontroller without a general-purpose OS. `os`: Linux, macOS or Windows host. */
  readonly platform: 'mcu' | 'os';
  /** Radios the product exposes to Haus (a disabled radio is absent). */
  readonly radios: readonly HubRadio[];
  readonly psramMiB?: number;
  /** Override for OS hosts without the resources for audio/video work. Defaults to true on `os`. */
  readonly mediaCapable?: boolean;
}

/** Smallest PSRAM that runs one sandboxed WebAssembly driver (Phase 76.1: ~96 KiB per plugin). */
export const WASM_MIN_PSRAM_MIB = 4;

/**
 * Hardware facts for the embedded firmware targets (docs/architecture/nano-spec and
 * firmware/nano/boards/profiles.ts). The Nano radios list omits Bluetooth because the owner
 * disabled it on every Nano image (Phase 76 §25), not because the silicon lacks it.
 *
 * Linux and other OS Hubs (Air, Pro, Max, DIY) are not listed: they detect radios, attached
 * coprocessors and media resources at runtime and pass the result to the manifest builder.
 */
export const EMBEDDED_TARGET_HARDWARE = {
  'nano-wroom': { platform: 'mcu', radios: ['wifi'], psramMiB: 0 },
  'nano-s3': { platform: 'mcu', radios: ['wifi'], psramMiB: 8 },
  'mini-p4-c5': { platform: 'mcu', radios: ['wifi', 'bluetooth'], psramMiB: 32 },
  'mini-p4-c6': { platform: 'mcu', radios: ['wifi', 'bluetooth'], psramMiB: 32 },
  'mini-p4-c5-h2': {
    platform: 'mcu',
    radios: ['wifi', 'bluetooth', 'thread', 'zigbee'],
    psramMiB: 32,
  },
  'mini-p4-c6-h2': {
    platform: 'mcu',
    radios: ['wifi', 'bluetooth', 'thread', 'zigbee'],
    psramMiB: 32,
  },
} as const satisfies Record<string, HubHardware>;

export type EmbeddedTarget = keyof typeof EMBEDDED_TARGET_HARDWARE;

const radioCapability: Partial<Record<string, HubRadio>> = {
  'radio.wifi': 'wifi',
  'radio.bluetooth': 'bluetooth',
  'radio.zigbee': 'zigbee',
  'radio.thread': 'thread',
};

/** Whether the hardware can ever run a capability: `undefined` when it can, else the reason. */
export function hardwareLimit(
  definition: CapabilityDefinition,
  hardware: HubHardware,
): { state: 'unsupported' | 'hardware-missing'; reason: string } | undefined {
  const radio = radioCapability[definition.id];
  if (radio && !hardware.radios.includes(radio))
    return { state: 'hardware-missing', reason: `radio:${radio}` };
  if (hardware.platform === 'mcu' && definition.weight !== 'control')
    return { state: 'unsupported', reason: `weight:${definition.weight}` };
  if (
    hardware.platform === 'os' &&
    definition.weight === 'media' &&
    hardware.mediaCapable === false
  )
    return { state: 'hardware-missing', reason: 'media-resources' };
  if (
    definition.id === 'integration.kitsune.wasm' &&
    hardware.platform === 'mcu' &&
    (hardware.psramMiB ?? 0) < WASM_MIN_PSRAM_MIB
  )
    return { state: 'hardware-missing', reason: 'psram' };
  return undefined;
}

/**
 * Capabilities the hardware can ever run, closed over `requires`: the upper bound a firmware
 * image may report. A capability whose requirement the hardware cannot run is excluded too.
 */
export function designCapabilities(
  hardware: HubHardware,
  registry: readonly CapabilityDefinition[],
): CapabilityId[] {
  const allowed = new Set<string>(
    registry.filter((d) => !hardwareLimit(d, hardware)).map((d) => d.id),
  );
  let changed = true;
  while (changed) {
    changed = false;
    for (const definition of registry) {
      if (allowed.has(definition.id) && definition.requires.some((r) => !allowed.has(r))) {
        allowed.delete(definition.id);
        changed = true;
      }
    }
  }
  return registry.filter((d) => allowed.has(d.id)).map((d) => d.id);
}
