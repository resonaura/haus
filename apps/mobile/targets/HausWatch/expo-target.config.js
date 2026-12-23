/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The app on an Apple Watch. It comes with the phone's app and also works without it. */
module.exports = {
  type: 'watch',
  name: 'HausWatch',
  displayName: 'Haus',
  bundleIdentifier: '.watchkitapp',
  deploymentTarget: '10.0',
  icon: '../../assets/icon.png',
  frameworks: ['SwiftUI', 'WatchConnectivity', 'WidgetKit'],
  entitlements: { 'com.apple.security.application-groups': ['group.app.haus.mobile.watch'] },
};
