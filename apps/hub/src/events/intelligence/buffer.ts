/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ActivityObservationInput } from './types.js';

const MAX_BUFFERED_PER_CAMERA = 24;
const BUFFER_WINDOW_MS = 8_000;

/** Bounded pre-trigger observation ring so the triggering frames enter the event spatial map. */
export class ActivityObservationBuffer {
  private readonly items = new Map<string, ActivityObservationInput[]>();

  push(cameraId: string, obs: ActivityObservationInput): void {
    const cutoff = obs.capturedAt - BUFFER_WINDOW_MS;
    const prev = (this.items.get(cameraId) ?? []).filter((item) => item.capturedAt >= cutoff);
    prev.push(obs);
    this.items.set(cameraId, prev.slice(-MAX_BUFFERED_PER_CAMERA));
  }

  drain(cameraId: string, sinceAt: number): ActivityObservationInput[] {
    const existing = this.items.get(cameraId);
    if (!existing?.length) return [];
    this.items.delete(cameraId);
    return existing.filter((item) => item.capturedAt >= sinceAt - BUFFER_WINDOW_MS);
  }

  clear(): void {
    this.items.clear();
  }
}
