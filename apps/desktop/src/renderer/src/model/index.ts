/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type {
  Area,
  Category,
  Device,
  EntityRegistryEntry,
  HassEntity,
  HausAccessory,
  HausAction,
  HausModel,
  HausRoom,
  Snapshot,
} from './types';
export { entityDomain, resolveCapabilities } from '@haus/ha/view/capabilities';
export {
  effectiveArea,
  entityCategory,
  isSegmentEntity,
  isStatefulScene,
  normalizeHome,
} from '@haus/ha/view/normalize';
export { applyDemoAction } from '@haus/ha/view/demo/action';
export { buildAction } from '@haus/ha/view/controls/action';
export { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
export { generateDashboard } from './dashboard';
export {
  assignSnapshotHausIds,
  resolveDeviceHausId,
  resolveEntityHausId,
} from '@haus/ha/view/device-identity';
export { deriveDeviceHausAddress, deriveEndpointHausAddress } from '@haus/core/identity';
