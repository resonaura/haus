/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { requireOptionalNativeModule } from 'expo';
import type { SurfaceDevice } from '@haus/client/surface';
import { createSurfaceDevice, type NativeSurface } from './device';

const NOTES = ['ExpoNotifications', 'ExpoBackgroundTask', 'ExpoTaskManager'];

/** Widgets, shortcuts and notifications. Nothing in Expo Go and in a build older than the module. */
export function surfaceDevice(): SurfaceDevice | undefined {
  const native = requireOptionalNativeModule<NativeSurface>('HausSurface');
  if (!native) return undefined;
  if (!NOTES.every((name) => requireOptionalNativeModule(name) !== null))
    return createSurfaceDevice(native);
  const { systemNotes } = require('./notes') as typeof import('./notes');
  return createSurfaceDevice(native, systemNotes());
}
