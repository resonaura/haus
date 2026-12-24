/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ExpoConfig } from 'expo/config';

const asked = (name: string) => ['1', 'true'].includes(process.env[name] ?? '');
const TV = asked('EXPO_TV');
const QUEST = asked('EXPO_QUEST');

/** What a TV has no use for: it hears nothing, and records nobody's screen. */
const PHONE_PERMISSIONS = [
  'android.permission.RECORD_AUDIO',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
];

/**
 * What a headset has no use for either. The template of Expo asks for the first three, and an app
 * that wants to draw over others is not let into the store of Meta. Libraries ask for the last two:
 * the headset itself decides when to sleep, and the video player asks before it takes the lock and
 * plays without it; there is no Google Play to say where an app was installed from.
 */
const HEADSET_PERMISSIONS = [
  ...PHONE_PERMISSIONS,
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.WAKE_LOCK',
  'com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE',
];
/** Plugins for widgets, watches, notifications and the sound of a phone. */
const PHONE_PLUGINS = new Set([
  'expo-notifications',
  'expo-background-task',
  './modules/haus-audio/plugin/withHausAudio.js',
  '@bacons/apple-targets',
]);

/** Meta Quest: the pages of the phone and the tablet in a panel. There is no Apple app of it. */
const quest = (config: Partial<ExpoConfig>): Partial<ExpoConfig> => ({
  ...config,
  platforms: ['android'],
  android: { ...config.android, permissions: [], blockedPermissions: HEADSET_PERMISSIONS },
  plugins: [
    ...(config.plugins ?? []).filter(
      (plugin) => typeof plugin !== 'string' || !PHONE_PLUGINS.has(plugin),
    ),
    './plugins/horizon.js',
  ],
});

const images = (name: string) => `./assets/tv/${name}.png`;
const layers = (name: string) => ({
  front: images(`${name}-front`),
  back: images(`${name}-back`),
});

/**
 * `app.json` is the phone and the tablet. With `EXPO_TV=1` the same project is an app for Apple TV
 * and Android TV: its own first screen, no pages with addresses, no microphone. With `EXPO_QUEST=1`
 * it is an app for Meta Quest. Apple Vision Pro runs the app of the iPad as it is.
 */
export default ({ config }: { config: Partial<ExpoConfig> }): Partial<ExpoConfig> => {
  if (TV && QUEST) throw new Error('EXPO_TV and EXPO_QUEST are two apps. Build one at a time.');
  if (QUEST) return quest(config);
  if (!TV) return config;
  const { NSMicrophoneUsageDescription: _microphone, ...infoPlist } = config.ios?.infoPlist ?? {};
  return {
    ...config,
    experiments: undefined,
    // The group is for the widgets of the phone.
    ios: { ...config.ios, supportsTablet: undefined, entitlements: undefined, infoPlist },
    android: {
      ...config.android,
      permissions: [],
      blockedPermissions: PHONE_PERMISSIONS,
    },
    plugins: [
      './modules/haus-surface/plugin/withoutPush.js',
      './modules/haus-surface/plugin/withReactNative.js',
      './plugins/hermes.js',
      'expo-secure-store',
      [
        '@react-native-tvos/config-tv',
        {
          isTV: true,
          tvosDeploymentTarget: '16.4',
          androidTVBanner: images('banner'),
          appleTVImages: {
            iconLayers: layers('large'),
            iconSmallLayers: layers('small'),
            iconSmall2xLayers: layers('small-double'),
            topShelf: images('shelf'),
            topShelf2x: images('shelf-double'),
            topShelfWide: images('shelf-wide'),
            topShelfWide2x: images('shelf-wide-double'),
          },
        },
      ],
    ],
  };
};
