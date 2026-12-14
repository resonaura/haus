/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

// Enforcement contracts every domain may import. The manifest service, its probe table and the
// module that mounts them live in ../manifest, which only the composition root imports (§9).
export { CapabilityGuard, RequireCapability, ServesCapability } from './guard.js';
export { HUB_CAPABILITIES, type HubCapabilitySource } from './tokens.js';
