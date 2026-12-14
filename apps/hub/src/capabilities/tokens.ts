/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Leaf module: controllers, guards and the auth handshake import this without pulling in the
// probe table, so no domain module gains a dependency on every other domain.

import type { CapabilityManifest } from '@haus/core/capabilities';

export const HUB_CAPABILITIES = Symbol('HUB_CAPABILITIES');

export interface HubCapabilitySource {
  /** The current manifest; recomputed from mounted services and configuration. */
  manifest(): CapabilityManifest;
}
