/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const { withPodfile } = require('expo/config-plugins');

const LINE =
  "ENV['REACT_NATIVE_NODE_MODULES_DIR'] ||= File.expand_path('../node_modules', __dir__)\n";

/** @param {string} podfile */
const locate = (podfile) => (podfile.startsWith(LINE) ? podfile : LINE + podfile);

/**
 * React Native here is its fork for TVs, and pnpm keeps it in a folder with the fork's name. The
 * podspec of `react-native-svg` looks for a folder called `react-native` next to it, finds none
 * and stops. The link in our own `node_modules` has that name.
 */
const withReactNative = (config) =>
  withPodfile(config, (podfile) => {
    podfile.modResults.contents = locate(podfile.modResults.contents);
    return podfile;
  });
module.exports = Object.assign(withReactNative, { locate });
