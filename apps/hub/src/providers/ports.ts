/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { NativeCameraSources } from '../camera/control/sources.js';

/*
 * Ports the generic provider domain consumes (Phase 78 §9). Providers own these tokens;
 * the camera domain binds the camera sources and the HA adapter binds the native entity
 * mirror, so providers never import either implementation.
 */

/** Native camera sources (camera/control/sources.ts): preview, import and registry merge. */
export const NATIVE_CAMERA_SOURCES = Symbol('NATIVE_CAMERA_SOURCES');
export type NativeCameraSourcesPort = Pick<
  NativeCameraSources,
  'rows' | 'preview' | 'import' | 'merge'
>;
/** HA native entity mirror, bound only on HA appliances. */
export const NATIVE_ENTITIES = 'NATIVE_ENTITIES';
/** HA native migration, bound only on HA appliances. */
export const NATIVE_MIGRATION = 'NATIVE_MIGRATION';
