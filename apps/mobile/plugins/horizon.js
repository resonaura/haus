/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const {
  AndroidConfig,
  withAndroidManifest,
  withGradleProperties,
  withMainApplication,
  withSettingsGradle,
} = require('expo/config-plugins');

/**
 * What Horizon OS needs of the Android project so that the app is a flat panel that a person can
 * resize. The sources of every value are in `docs/architecture/clients/headsets.md`.
 */

const DEVICES = 'quest2|questpro|quest3|quest3s|vrglasses';
/** Every headset that is still supported has Android 12L or newer. */
const MIN_SDK = '32';
const PANEL = {
  'android:defaultWidth': '1024dp',
  'android:defaultHeight': '640dp',
  // The narrowest phone that the pages are made for.
  'android:minWidth': '360dp',
  'android:minHeight': '500dp',
};

/** Widgets, a watch, notifications and the sound of a phone. Two of them need Google Play. */
const LEFT_OUT = [
  'expo-background-task',
  'expo-notifications',
  'expo-task-manager',
  'haus-audio',
  'haus-surface',
  'haus-wrist',
];

/** @param {import('expo/config-plugins').AndroidManifest} android */
function panel(android) {
  const { manifest } = android;
  manifest.$['android:installLocation'] = 'auto';
  const tracking = 'android.hardware.vr.headtracking';
  manifest['uses-feature'] = [
    ...(manifest['uses-feature'] ?? []).filter((item) => item.$['android:name'] !== tracking),
    // A panel stays where it is put. It does not follow the head.
    { $: { 'android:name': tracking, 'android:required': 'false', 'android:version': '1' } },
  ];
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(android);
  // Since Android 14 one start in about a hundred looks for faults of memory. It reads the stack of
  // the thread to say where, and Hermes runs on a stack of its own: reading past its end is a crash.
  application.$['android:gwpAsanMode'] = 'never';
  AndroidConfig.Manifest.addMetaDataItemToMainApplication(
    application,
    'com.oculus.supportedDevices',
    DEVICES,
  );
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(android);
  activity.$['android:resizeableActivity'] = 'true';
  activity.$['android:excludeFromRecents'] = 'true';
  // A controller that is picked up is a new way to navigate and must not start the page again.
  const changes = new Set((activity.$['android:configChanges'] ?? '').split('|').filter(Boolean));
  activity.$['android:configChanges'] = [...changes.add('navigation')].join('|');
  activity.layout = [{ $: PANEL }];
  return android;
}

const FLAG = 'com.facebook.react.config.ReactFeatureFlags.dispatchPointerEvents = true';

/**
 * React Native for Android says nothing about a pointer that only points, unless it is asked to.
 * @param {string} application `MainApplication.kt`
 */
function hover(application) {
  if (application.includes(FLAG)) return application;
  const start = '    super.onCreate()\n';
  if (!application.includes(start)) throw new Error('MainApplication.kt has no onCreate any more.');
  return application.replace(start, `${start}    @Suppress("DEPRECATION")\n    run { ${FLAG} }\n`);
}

/** @param {string} settings `settings.gradle` */
function leaveOut(settings) {
  const list = `expoAutolinking.exclude = [${LEFT_OUT.map((name) => `'${name}'`).join(', ')}]\n`;
  if (settings.includes(list)) return settings;
  const start = 'expoAutolinking.useExpoModules()';
  if (!settings.includes(start)) throw new Error('settings.gradle links Expo modules differently.');
  return settings.replace(start, `${list}${start}`);
}

/** @typedef {import('expo/config-plugins').AndroidConfig.Properties.PropertiesItem} Property */
/**
 * @param {readonly Property[]} all `gradle.properties`
 * @returns {Property[]}
 */
const sdk = (all) => [
  ...all.filter((item) => item.type !== 'property' || item.key !== 'android.minSdkVersion'),
  { type: 'property', key: 'android.minSdkVersion', value: MIN_SDK },
];

module.exports = (config) => {
  const steps = [
    [withAndroidManifest, panel],
    [withGradleProperties, sdk],
  ];
  const files = [
    [withMainApplication, hover],
    [withSettingsGradle, leaveOut],
  ];
  for (const [change, edit] of steps)
    config = change(config, (file) => ({ ...file, modResults: edit(file.modResults) }));
  for (const [change, edit] of files)
    config = change(config, (file) => {
      file.modResults.contents = edit(file.modResults.contents);
      return file;
    });
  return config;
};
module.exports.panel = panel;
module.exports.hover = hover;
module.exports.leaveOut = leaveOut;
module.exports.sdk = sdk;
