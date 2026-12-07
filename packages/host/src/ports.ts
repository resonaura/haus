/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CachedCameraSnapshot } from '@haus/ha/native-types';

/** Home-scoped last camera frames; the embedding shell owns encryption and disk budgets. */
export interface HostCameraSnapshotCache {
  get(home: string, id: string): Promise<CachedCameraSnapshot | null>;
  put(home: string, id: string, value: CachedCameraSnapshot): void;
}

/** Persistent per-camera access routes; the embedding shell owns the secure storage backend. */
export interface HostCameraAccessStore {
  loadCameraAccess(): Promise<unknown>;
  saveCameraAccess(
    scope: string,
    clientId: string,
    cameraId: string,
    routes: unknown,
  ): Promise<void>;
}
