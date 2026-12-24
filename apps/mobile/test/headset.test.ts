/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The third app of this project: a panel on Horizon OS. The other two must not notice it. */
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../app.json';
import hermes from '../plugins/hermes.js';
import horizon from '../plugins/horizon.js';

const load = async (env: Readonly<Record<string, string>>) => {
  for (const name of ['EXPO_TV', 'EXPO_QUEST']) vi.stubEnv(name, env[name] ?? '');
  vi.resetModules();
  const { default: build } = await import('../app.config');
  return build({ config: app.expo as Parameters<typeof build>[0]['config'] });
};
const extensions = (env: Readonly<Record<string, string>>): readonly string[] => {
  for (const name of ['EXPO_TV', 'EXPO_QUEST']) vi.stubEnv(name, env[name] ?? '');
  const require = createRequire(import.meta.url);
  const file = require.resolve('../metro.config.cjs');
  delete require.cache[file];
  return (require(file) as { resolver: { sourceExts: readonly string[] } }).resolver.sourceExts;
};
afterEach(() => vi.unstubAllEnvs());

const android = () => ({
  manifest: {
    $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
    queries: [],
    application: [
      {
        $: { 'android:name': '.MainApplication' },
        activity: [
          {
            $: { 'android:name': '.MainActivity', 'android:configChanges': 'keyboard|screenSize' },
            'intent-filter': [
              {
                action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
                category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
              },
            ],
          },
        ],
      },
    ],
  },
});

it('no app for Android looks for faults of memory, which ends it on the stack of Hermes', async () => {
  const phone = await load({});
  const others = [await load({ EXPO_TV: '1' }), await load({ EXPO_QUEST: '1' })];
  for (const { plugins } of [phone, ...others]) expect(plugins).toContain('./plugins/hermes.js');
  expect(hermes.unsampled(android()).manifest.application).toMatchObject([
    { $: { 'android:gwpAsanMode': 'never' } },
  ]);
});

describe('the build for Meta Quest', () => {
  it('leaves the phone and the TV as they are', async () => {
    expect(await load({})).toEqual(app.expo);
    expect(JSON.stringify(await load({ EXPO_TV: '1' }))).not.toContain('horizon');
    await expect(load({ EXPO_TV: '1', EXPO_QUEST: '1' })).rejects.toThrow(/one at a time/);
  });

  it('has the pages of the phone, and no widget, watch or notification', async () => {
    const plugins = JSON.stringify((await load({ EXPO_QUEST: '1' })).plugins);
    expect(plugins).toContain('expo-router');
    expect(plugins).toContain('./plugins/horizon.js');
    expect(plugins).not.toMatch(/notifications|background|apple-targets|haus-audio/);
  });

  it('asks not to listen, to record, to draw over others or to stay awake', async () => {
    const { android: build } = await load({ EXPO_QUEST: '1' });
    expect(build?.permissions).toEqual([]);
    expect(build?.blockedPermissions).toEqual(
      expect.arrayContaining([
        ...app.expo.android.permissions,
        'android.permission.SYSTEM_ALERT_WINDOW',
        'android.permission.WAKE_LOCK',
      ]),
    );
  });

  // The first of these to run loads all of Metro, which takes seconds from a slow disk.
  it('takes `name.quest.ts` only for a headset', { timeout: 30_000 }, () => {
    expect(extensions({ EXPO_QUEST: '1' })[0]).toBe('quest.ts');
    expect(extensions({ EXPO_TV: '1' })).not.toContain('quest.ts');
    expect(extensions({}).filter((name) => /^(quest|tv)\./.test(name))).toEqual([]);
  });

  it('has a way back on the screen, which a phone does not need', async () => {
    expect((await import('../src/platform/back/index.quest')).backButton).toBe(true);
    expect((await import('../src/platform/back')).backButton).toBe(false);
  });
});

describe('the Android project for Horizon OS', () => {
  it('is a panel that can be resized, on every headset of Meta', () => {
    const { manifest } = horizon.panel(android());
    const [application] = manifest.application ?? [];
    const [activity] = application?.activity ?? [];
    expect(manifest.$).toHaveProperty(['android:installLocation'], 'auto');
    expect(application).toMatchObject({
      'meta-data': [
        {
          $: {
            'android:name': 'com.oculus.supportedDevices',
            'android:value': 'quest2|questpro|quest3|quest3s|vrglasses',
          },
        },
      ],
    });
    expect(activity).toMatchObject({
      $: {
        'android:resizeableActivity': 'true',
        'android:excludeFromRecents': 'true',
        'android:configChanges': 'keyboard|screenSize|navigation',
      },
      layout: [{ $: { 'android:defaultWidth': '1024dp', 'android:minWidth': '360dp' } }],
    });
  });

  it('is no immersive app and does not need the head to be followed', () => {
    const once = horizon.panel(android());
    expect(JSON.stringify(once)).not.toContain('com.oculus.intent.category.VR');
    expect(horizon.panel(once).manifest).toMatchObject({
      'uses-feature': [
        { $: { 'android:name': 'android.hardware.vr.headtracking', 'android:required': 'false' } },
      ],
    });
  });

  it('hears a pointer that only points', () => {
    const source = 'class A {\n  override fun onCreate() {\n    super.onCreate()\n  }\n}\n';
    const once = horizon.hover(source);
    expect(once).toMatch(/super\.onCreate\(\)\n[^}]*dispatchPointerEvents = true/);
    expect(horizon.hover(once)).toBe(once);
    expect(() => horizon.hover('class A')).toThrow(/onCreate/);
  });

  it('links nothing that needs Google Play', () => {
    const once = horizon.leaveOut('expoAutolinking.useExpoModules()\n');
    expect(once).toMatch(
      /exclude = \[.*'expo-notifications'.*'haus-wrist'.*\]\nexpoAutolinking\.use/,
    );
    expect(horizon.leaveOut(once)).toBe(once);
    expect(() => horizon.leaveOut('')).toThrow(/links Expo modules/);
  });

  it('starts at Android 12L, once', () => {
    const least = { type: 'property', key: 'android.minSdkVersion', value: '32' } as const;
    expect(horizon.sdk(horizon.sdk([{ ...least, value: '24' }]))).toEqual([least]);
  });
});
