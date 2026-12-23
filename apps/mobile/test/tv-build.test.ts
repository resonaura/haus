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
});
