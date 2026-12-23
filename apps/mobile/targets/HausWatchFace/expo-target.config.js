/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The complication. It reads a number that the app on the watch leaves for it, and no more. */
module.exports = {
  type: 'watch-widget',
  name: 'HausWatchFace',
  displayName: 'Haus',
  bundleIdentifier: '.watchkitapp.face',
  deploymentTarget: '10.0',
  frameworks: ['SwiftUI', 'WidgetKit'],
  entitlements: { 'com.apple.security.application-groups': ['group.app.haus.mobile.watch'] },
};
