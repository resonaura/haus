/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

/**
 * Since Android 14 one start in about a hundred looks for faults of memory. It reads the stack of
 * the thread to say where, and Hermes runs on a stack of its own: reading past its end is a crash.
 * @param {import('expo/config-plugins').AndroidManifest} android
 */
function unsampled(android) {
  const application = AndroidConfig.Manifest.getMainApplicationOrThrow(android);
  application.$['android:gwpAsanMode'] = 'never';
  return android;
}

const withHermes = (config) =>
  withAndroidManifest(config, (file) => ({ ...file, modResults: unsampled(file.modResults) }));
module.exports = Object.assign(withHermes, { unsampled });
