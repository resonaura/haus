/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { SurfaceDevice } from '@haus/client/surface';

/** `modules/haus-surface`: WidgetKit on iOS, app widgets on Android. Text goes over it. */
export interface NativeSurface {
  /** The newest picture for the widgets. Empty for no home. */
  show(news: string): void;
  shortcuts(items: string): void;
}

export function createSurfaceDevice(
  native: NativeSurface,
  notes?: SurfaceDevice['notes'],
): SurfaceDevice {
  return {
    show: (news) => native.show(news ? JSON.stringify(news) : ''),
    shortcuts: (items) => native.shortcuts(JSON.stringify(items)),
    ...(notes ? { notes } : {}),
  };
}
