/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const { withEntitlementsPlist } = require('expo/config-plugins');

/**
 * The phone makes its notifications itself. `expo-notifications` asks for the right to receive
 * them from Apple's servers as well, which Haus does not use and which needs a paid profile.
 * What a plugin changes is applied from the last one to the first, so this one has to be first.
 */
module.exports = (config) =>
  withEntitlementsPlist(config, (entitlements) => {
    delete entitlements.modResults['aps-environment'];
    return entitlements;
  });
