/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

const { EXPO_TV } = process.env;

/** Libraries without a build for tvOS stay out of its project. Android TV has them. */
module.exports =
  EXPO_TV === '1' || EXPO_TV === 'true'
    ? { dependencies: { '@dawidzawada/bonjour-zeroconf': { platforms: { ios: null } } } }
    : {};
