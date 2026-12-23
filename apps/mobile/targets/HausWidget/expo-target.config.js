/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** The widgets of the phone. They read a picture that the app leaves for them, and no more. */
module.exports = {
  type: 'widget',
  name: 'HausWidget',
  displayName: 'Haus',
  bundleIdentifier: '.widget',
  deploymentTarget: '17.0',
  frameworks: ['SwiftUI', 'WidgetKit'],
  entitlements: { 'com.apple.security.application-groups': ['group.app.haus.mobile'] },
};
