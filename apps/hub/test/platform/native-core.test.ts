/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCapabilityManifest } from '@haus/core/capabilities';
import { cameraDiscoveryRefusal } from '../../src/commissioning/admission.js';
import {
  loadHubNativeAddon,
  loadHubNativeAddonFrom,
  NativeCoreBridge,
  resolveHubNativeAddonCandidates,
} from '../../src/platform/native.js';

describe('Hub NativeCoreBridge (Node-API, zero shadow mirroring)', () => {
  it('loads the compiled C++23 native addon via package-relative resolution without shadow state', () => {
    const bridge = new NativeCoreBridge();
    try {
      expect(bridge.isLoaded()).toBe(true);
      const snap = bridge.snapshot();
      expect(snap.loaded).toBe(true);
      expect(snap.abiVersion).toBe(1);
      expect(snap.shadowMirroringEnabled).toBe(false);
      expect(snap.addonPath).toContain('haus_native.node');

      // Real production consumer: camera advert classification wired into admission.
      expect(bridge.classifyCameraAdvert('_rtsp._tcp.local')).not.toBe(0);
      expect(bridge.classifyCameraAdvert('_hap._tcp.local', '', '5')).toBe(0);

      const nanoManifest = buildCapabilityManifest({
        hub: {
          hubId: 'nano-test',
          productModel: 'nano',
          firmwareVersion: '1.0.0',
          apiVersion: 1,
          protocols: { capabilities: 1, live: 1, pairing: 1 },
        },
        hardware: { platform: 'mcu', radios: ['wifi'], psramMiB: 0 },
        runtime: {},
      });
      const refusal = cameraDiscoveryRefusal(nanoManifest, {
        details: { serviceType: '_rtsp._tcp.local' },
      });
      expect(refusal?.status).toBe('refused');
    } finally {
      bridge.dispose();
    }
    expect(bridge.isLoaded()).toBe(false);
  });

  it('executes single-owner Native Automation Engine rules and rejects invalid Node-API inputs', () => {
    const bridge = new NativeCoreBridge();
    const engine = bridge.createAutomationEngine(64);
    const addon = loadHubNativeAddon();
    expect(addon).not.toBeNull();
    expect(engine).not.toBeNull();
    try {
      // Register rule 1: when endpoint 10 prop 1 >= 1 (HAUS_OP_GTE = 3), command endpoint 20 action 1 = 1.
      expect(engine!.registerStateRule(1, 10, 1, 3, 1, 20, 1, 1)).toBe(true);
      expect(engine!.activeRules()).toBe(1);
      const noFire = engine!.dispatchState(10, 1, 0, 0, 1, 1000);
      expect(noFire.triggered).toBe(0);
      expect(noFire.commands).toHaveLength(0);

      const fired = engine!.dispatchState(10, 1, 0, 1, 2, 2000);
      expect(fired.triggered).toBe(1);
      expect(fired.commands).toHaveLength(1);
      expect(fired.commands[0]?.endpointId).toBe(20);
      expect(fired.commands[0]?.value).toBe(1);

      expect(engine!.unregisterRule(1)).toBe(true);
      expect(engine!.activeRules()).toBe(0);

      // Strict Node-API TypedArray & bounds validation.
      const st = addon!.stateCreate(32);
      try {
        expect(() =>
          Reflect.apply(addon!.stateApplyBatch, addon, [
            st,
            new Uint8Array([1]),
            new Uint8Array([0]),
            new Int32Array([1]),
            new Uint8Array([0]),
            1000,
          ]),
        ).toThrow(TypeError);
        expect(() =>
          addon!.stateApplyBatch(
            st,
            new Uint32Array([1, 2]),
            new Uint8Array([0]),
            new Int32Array([1]),
            new Uint8Array([0]),
            1000,
          ),
        ).toThrow(RangeError);
        expect(() => addon!.probeHttpAsync('127.0.0.1', 70000, '/')).toThrow(RangeError);
      } finally {
        addon!.stateClose(st);
      }
    } finally {
      engine?.close();
      bridge.dispose();
    }
  });

  it('resolves and loads haus_native.node from a standalone deployed tree outside the monorepo', () => {
    const snap = new NativeCoreBridge().snapshot();
    expect(snap.loaded).toBe(true);
    expect(snap.addonPath).not.toBeNull();

    const archTag = `${process.platform}-${process.arch}`;
    const standalone = realpathSync(mkdtempSync(join(tmpdir(), 'haus-standalone-hub-')));
    try {
      const fakeModule = join(standalone, 'dist/platform/native.js');
      const fakeNativePkg = join(standalone, 'node_modules/@haus/native');
      const fakeArchDir = join(fakeNativePkg, 'bindings/node/build', archTag);
      mkdirSync(join(standalone, 'dist/platform'), { recursive: true });
      mkdirSync(fakeArchDir, { recursive: true });
      writeFileSync(fakeModule, '// standalone probe\n');
      writeFileSync(
        join(fakeNativePkg, 'package.json'),
        JSON.stringify({
          name: '@haus/native',
          type: 'module',
          exports: {
            '.': './bindings/node/index.ts',
            './node': './bindings/node/index.ts',
            './package.json': './package.json',
          },
        }),
      );
      copyFileSync(snap.addonPath!, join(fakeArchDir, 'haus_native.node'));

      const standaloneUrl = pathToFileURL(fakeModule).href;
      const candidates = resolveHubNativeAddonCandidates(standaloneUrl, archTag);
      expect(candidates[0]).toBe(join(fakeArchDir, 'haus_native.node'));

      const loaded = loadHubNativeAddonFrom(standaloneUrl, archTag);
      expect(loaded).not.toBeNull();
      expect(loaded?.addon.abiVersion).toBe(1);
      expect(loaded?.addonPath).toBe(join(fakeArchDir, 'haus_native.node'));

      // Wrong arch with no generic fallback returns null cleanly instead of throwing.
      const missing = loadHubNativeAddonFrom(standaloneUrl, 'nonexistent-arch');
      expect(missing).toBeNull();
    } finally {
      rmSync(standalone, { recursive: true, force: true });
    }
  });
});
