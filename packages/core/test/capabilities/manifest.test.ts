/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_IDS,
  CAPABILITY_REGISTRY,
  EMBEDDED_TARGET_HARDWARE,
  admitWorkload,
  buildCapabilityManifest,
  capabilityEntry,
  designCapabilities,
  parseCapabilityManifest,
  validateCapabilityRegistry,
  viewCapability,
  type CapabilityDefinition,
  type CapabilityId,
  type CapabilityRuntimeReport,
  type HubDescriptor,
} from '../../src/capabilities/index.js';

const hub: HubDescriptor = {
  hubId: 'hub-test',
  productModel: 'nano',
  firmwareVersion: '0.78.0',
  apiVersion: 1,
  protocols: { live: 1 },
};

function allAvailable(): Partial<Record<CapabilityId, CapabilityRuntimeReport>> {
  return Object.fromEntries(CAPABILITY_IDS.map((id) => [id, { state: 'available' as const }]));
}

describe('capability registry', () => {
  it('holds its own invariants', () => {
    expect(validateCapabilityRegistry()).toEqual([]);
    const codes = CAPABILITY_REGISTRY.map((d) => d.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('rejects duplicate codes, unknown dependencies, cycles and retired code reuse', () => {
    const base: CapabilityDefinition[] = [
      { code: 1, id: 'hub.core', weight: 'control', requires: [], title: 'a' },
      { code: 2, id: 'hub.storage', weight: 'control', requires: ['hub.history'], title: 'b' },
      { code: 2, id: 'hub.history', weight: 'control', requires: ['hub.storage'], title: 'c' },
      { code: 3, id: 'hub.live', weight: 'control', requires: ['hub.backup'], title: 'd' },
    ];
    const errors = validateCapabilityRegistry(base, [3]);
    expect(errors).toContain('duplicate code 2');
    expect(errors).toContain('hub.live requires unknown hub.backup');
    expect(errors).toContain('retired code 3 reused');
    expect(errors.some((e) => e.startsWith('dependency cycle'))).toBe(true);
  });
});

describe('capability manifest', () => {
  it('derives Nano WROOM limits from hardware, not from the product name', () => {
    const manifest = buildCapabilityManifest({
      hub,
      hardware: EMBEDDED_TARGET_HARDWARE['nano-wroom'],
      runtime: allAvailable(),
    });
    const state = (id: CapabilityId) => capabilityEntry(manifest, id)?.state;
    expect(state('hub.core')).toBe('available');
    expect(state('camera.live')).toBe('unsupported');
    expect(state('integration.kitsune.full')).toBe('unsupported');
    expect(state('radio.bluetooth')).toBe('hardware-missing');
    expect(state('integration.kitsune.wasm')).toBe('hardware-missing');
    const homekitBle = capabilityEntry(manifest, 'protocol.homekit.ble');
    expect(homekitBle).toMatchObject({
      state: 'hardware-missing',
      reason: 'requires:radio.bluetooth',
    });
    expect(manifest.capabilities).toHaveLength(CAPABILITY_REGISTRY.length);
  });

  it('allows sandboxed drivers where PSRAM exists and media only on OS hosts', () => {
    const s3 = designCapabilities(EMBEDDED_TARGET_HARDWARE['nano-s3'], CAPABILITY_REGISTRY);
    expect(s3).toContain('integration.kitsune.wasm');
    expect(s3).not.toContain('camera.live');
    const air = designCapabilities(
      { platform: 'os', radios: ['wifi', 'bluetooth'] },
      CAPABILITY_REGISTRY,
    );
    expect(air).toContain('camera.nvr');
    const headless = designCapabilities(
      { platform: 'os', radios: [], mediaCapable: false },
      CAPABILITY_REGISTRY,
    );
    expect(headless).not.toContain('camera.live');
    expect(headless).toContain('integration.kitsune.full');
  });

  it('treats a capability without a runtime report as not compiled', () => {
    const manifest = buildCapabilityManifest({
      hub,
      hardware: EMBEDDED_TARGET_HARDWARE['nano-s3'],
      runtime: { 'hub.core': { state: 'available' } },
    });
    expect(capabilityEntry(manifest, 'protocol.matter.controller')?.state).toBe('not-compiled');
  });

  it('downgrades a capability whose requirement is unusable', () => {
    const runtime = allAvailable();
    runtime['hub.cluster'] = { state: 'unavailable', reason: 'peer-keys-missing' };
    const manifest = buildCapabilityManifest({
      hub,
      hardware: EMBEDDED_TARGET_HARDWARE['nano-s3'],
      runtime,
    });
    expect(capabilityEntry(manifest, 'hub.cluster.coordinator')).toMatchObject({
      state: 'unavailable',
      reason: 'requires:hub.cluster',
    });
  });

  it('presents cluster-provided camera features without hosting them locally', () => {
    const manifest = buildCapabilityManifest({
      hub,
      hardware: EMBEDDED_TARGET_HARDWARE['nano-wroom'],
      runtime: allAvailable(),
      delegated: {
        'camera.discovery': { kind: 'cluster', id: 'air-1' },
        'camera.live': { kind: 'cluster', id: 'air-1' },
      },
    });
    expect(viewCapability(manifest, 'camera.live')).toMatchObject({
      presentation: 'cluster',
      provider: { kind: 'cluster', id: 'air-1' },
    });
    expect(admitWorkload(manifest, ['camera.live'])).toEqual({
      admitted: false,
      missing: ['camera.live'],
      delegateTo: 'air-1',
    });
    expect(admitWorkload(manifest, ['camera.nvr'])).toEqual({
      admitted: false,
      missing: ['camera.nvr'],
    });
    expect(admitWorkload(manifest, ['automation.execute'])).toEqual({ admitted: true });
  });

  it('maps every state to one UI presentation', () => {
    const runtime = allAvailable();
    runtime['protocol.matter.controller'] = { state: 'unconfigured' };
    runtime['protocol.mqtt.client'] = { state: 'unavailable', reason: 'broker-offline' };
    runtime['integration.clientAssisted'] = {
      state: 'client-assisted',
      provider: { kind: 'client', id: 'phone-1' },
    };
    const manifest = buildCapabilityManifest({
      hub,
      hardware: EMBEDDED_TARGET_HARDWARE['nano-s3'],
      runtime,
    });
    expect(viewCapability(manifest, 'hub.core').presentation).toBe('local');
    expect(viewCapability(manifest, 'protocol.matter.controller').presentation).toBe('setup');
    expect(viewCapability(manifest, 'protocol.mqtt.client')).toMatchObject({
      presentation: 'unavailable',
      reason: 'broker-offline',
    });
    expect(viewCapability(manifest, 'integration.clientAssisted').presentation).toBe('client');
    expect(viewCapability(manifest, 'camera.ai').presentation).toBe('hidden');
    expect(viewCapability(undefined, 'hub.core').presentation).toBe('hidden');
  });

  it('keeps the revision stable for equal content and changes it on any state change', () => {
    const input = { hub, hardware: EMBEDDED_TARGET_HARDWARE['nano-s3'], runtime: allAvailable() };
    const first = buildCapabilityManifest(input);
    expect(buildCapabilityManifest(input).revision).toBe(first.revision);
    const runtime = allAvailable();
    runtime['protocol.mqtt.client'] = { state: 'unavailable' };
    expect(buildCapabilityManifest({ ...input, runtime }).revision).not.toBe(first.revision);
    const limited = buildCapabilityManifest({ ...input, limits: { maxDevices: 64 } });
    expect(limited.revision).not.toBe(first.revision);
  });
});

describe('capability manifest parsing', () => {
  const manifest = buildCapabilityManifest({
    hub,
    hardware: EMBEDDED_TARGET_HARDWARE['nano-wroom'],
    runtime: allAvailable(),
    limits: { maxDevices: 24, maxRules: 96 },
  });

  it('round-trips through JSON and verifies the revision', () => {
    const parsed = parseCapabilityManifest(JSON.parse(JSON.stringify(manifest)));
    expect(parsed?.revisionMatches).toBe(true);
    expect(parsed?.capabilities).toEqual(manifest.capabilities);
    expect(parsed?.limits).toEqual({ maxDevices: 24, maxRules: 96 });
  });

  it('flags a revision that does not match the content', () => {
    const tampered = JSON.parse(JSON.stringify(manifest));
    tampered.capabilities[0].state = 'unavailable';
    expect(parseCapabilityManifest(tampered)?.revisionMatches).toBe(false);
  });

  it('keeps unknown ids from newer Hubs and downgrades unknown states', () => {
    const newer = JSON.parse(JSON.stringify(manifest));
    newer.capabilities.push({ id: 'future.feature', state: 'available' });
    newer.capabilities[0].state = 'warming-up';
    const parsed = parseCapabilityManifest(newer);
    expect(parsed?.capabilities.at(-1)).toEqual({ id: 'future.feature', state: 'available' });
    expect(parsed?.capabilities[0]?.state).toBe('unavailable');
  });

  it('rejects malformed or hostile manifests', () => {
    const clone = () => JSON.parse(JSON.stringify(manifest));
    const duplicate = clone();
    duplicate.capabilities.push(duplicate.capabilities[0]);
    const noProvider = clone();
    noProvider.capabilities[0] = { id: 'hub.core', state: 'delegated' };
    const badLimit = clone();
    badLimit.limits = { maxDevices: 1.5 };
    const future = clone();
    future.schemaVersion = 99;
    const huge = clone();
    huge.capabilities = Array.from({ length: 2000 }, (_, i) => ({
      id: `x.y${i}`,
      state: 'available',
    }));
    const badId = clone();
    badId.capabilities[0].id = '../etc';
    for (const value of [duplicate, noProvider, badLimit, future, huge, badId, null, 'x', {}]) {
      expect(parseCapabilityManifest(value)).toBeUndefined();
    }
  });
});
