/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

const APP_GROUP_ID = 'group.app.haus.mobile.audio';
const BROADCAST_EXTENSION_BUNDLE_ID = 'app.haus.mobile.broadcast';

/**
 * Expo Config Plugin configuring:
 * - iOS App Group entitlement (`group.app.haus.mobile.audio`) shared between the host app
 *   and `HausBroadcastSampleHandler` ReplayKit Broadcast Upload Extension.
 * - Broadcast extension metadata in Info.plist for `RPSystemBroadcastPickerView`.
 */
function withHausAudio(config) {
  const ios = config.ios ?? {};
  const entitlements = ios.entitlements ?? {};
  const groups = Array.isArray(entitlements['com.apple.security.application-groups'])
    ? entitlements['com.apple.security.application-groups']
    : [];
  const nextGroups = groups.includes(APP_GROUP_ID) ? groups : [...groups, APP_GROUP_ID];

  return {
    ...config,
    ios: {
      ...ios,
      entitlements: {
        ...entitlements,
        'com.apple.security.application-groups': nextGroups,
      },
      infoPlist: {
        ...ios.infoPlist,
        HausBroadcastExtensionBundleIdentifier: BROADCAST_EXTENSION_BUNDLE_ID,
      },
    },
  };
}

module.exports = withHausAudio;
