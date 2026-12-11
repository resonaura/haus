/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

const { getDefaultConfig } = require('expo/metro-config');
const { resolve, sep } = require('node:path');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);
const typescriptSources = [
  resolve(__dirname, 'src'),
  ...['core', 'ha', 'state', 'ui', 'icons'].map((name) =>
    resolve(__dirname, '../../packages', name, 'src'),
  ),
].map((directory) => directory.concat(sep));
const reactPeerSources = [resolve(__dirname, '../../packages/ui/src').concat(sep)];
const kgxModule = /[\\/]node_modules[\\/]@kgx[\\/]/;
const appOrigin = resolve(__dirname, 'package.json');

// @kgx 0.1.0-alpha.0 sends React Native to TypeScript sources whose NodeNext `.js` specifiers
// Metro cannot map back to `.ts`. Resolve its built code instead, as later releases publish it.
const withoutReactNativeCondition = (context) => ({
  ...context,
  unstable_conditionNames: context.unstable_conditionNames.filter(
    (name) => name !== 'react-native',
  ),
  unstable_conditionsByPlatform: Object.fromEntries(
    Object.entries(context.unstable_conditionsByPlatform).map(([platform, names]) => [
      platform,
      names.filter((name) => name !== 'react-native'),
    ]),
  ),
});

// Shared packages use NodeNext ESM imports so their emitted JavaScript runs on Node.
// Metro consumes those same TypeScript sources through the react-native export.
config.resolver.resolveRequest = (context, moduleName, platform) => {
  // Resolve the UI peers from the app so React Native and shared JSX use the same React instance.
  if (
    (kgxModule.test(context.originModulePath) ||
      reactPeerSources.some((directory) => context.originModulePath.startsWith(directory))) &&
    /^(?:react(?:\/|$)|react-native(?:\/|$)|react-native-svg(?:\/|$)|expo-gl(?:\/|$)|three(?:\/|$))/.test(
      moduleName,
    )
  ) {
    return context.resolveRequest(
      { ...context, originModulePath: appOrigin },
      moduleName,
      platform,
    );
  }
  if (moduleName.startsWith('@kgx/')) {
    return context.resolveRequest(withoutReactNativeCondition(context), moduleName, platform);
  }
  const sourceImport =
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    typescriptSources.some((directory) => context.originModulePath.startsWith(directory));
  return context.resolveRequest(
    context,
    sourceImport ? moduleName.slice(0, -3) : moduleName,
    platform,
  );
};

module.exports = config;
