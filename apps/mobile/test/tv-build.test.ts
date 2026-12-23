/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** One project is two apps. What a TV must not ask for or contain is held here. */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../app.json';

const load = async (tv: string) => {
  vi.stubEnv('EXPO_TV', tv);
  vi.resetModules();
  const { default: build } = await import('../app.config');
  return build({ config: app.expo as Parameters<typeof build>[0]['config'] });
};
afterEach(() => vi.unstubAllEnvs());

describe('the build for a TV', () => {
  it('leaves the phone as app.json says', async () => {
    expect(await load('')).toEqual(app.expo);
  });

  it('asks for no microphone and records no screen', async () => {
    const config = await load('1');
    expect(config.ios?.infoPlist).not.toHaveProperty('NSMicrophoneUsageDescription');
    expect(config.ios?.infoPlist).toHaveProperty('NSLocalNetworkUsageDescription');
    expect(config.android?.permissions).toEqual([]);
    expect(config.android?.blockedPermissions).toEqual(app.expo.android.permissions);
  });

  it('has every picture that the home screens of TVs ask for', async () => {
    const files = JSON.stringify((await load('1')).plugins).match(/\.\/assets\/[\w/-]+\.png/g);
    expect(files).toHaveLength(11);
    for (const file of files ?? [])
      expect(existsSync(resolve(import.meta.dirname, '..', file))).toBe(true);
  });

  it('has no watch, which belongs to a person and their phone', async () => {
    expect(JSON.stringify((await load('')).plugins)).toContain('@bacons/apple-targets');
    expect(JSON.stringify((await load('1')).plugins)).not.toContain('@bacons/apple-targets');
  });

  it.each(['', '1'])('asks Apple for no push notifications (EXPO_TV=%s)', async (tv) => {
    // The first plugin has the last word about what an app is entitled to.
    const [first] = (await load(tv)).plugins ?? [];
    expect(first).toBe('./modules/haus-surface/plugin/withoutPush.js');
    expect(existsSync(resolve(import.meta.dirname, '..', String(first)))).toBe(true);
  });

  it.each(['', '1'])('tells the pods where React Native is (EXPO_TV=%s)', async (tv) => {
    expect((await load(tv)).plugins).toContain('./modules/haus-surface/plugin/withReactNative.js');
    const { locate } = await import('../modules/haus-surface/plugin/withReactNative.js');
    const once = locate("require 'json'\n");
    expect(once).toMatch(/^ENV\['REACT_NATIVE_NODE_MODULES_DIR'\] \|\|= .*\n/);
    expect(once.endsWith("require 'json'\n")).toBe(true);
    expect(locate(once)).toBe(once);
  });

  it('has no widgets and says nothing to a room while it is closed', async () => {
    const config = await load('1');
    expect(config.ios?.entitlements).toBeUndefined();
    expect(JSON.stringify(config.plugins)).not.toMatch(/notifications|background/);
  });
});
