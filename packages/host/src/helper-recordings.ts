/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { parseHelperJson } from './helper-service-validation.js';
import { recordingPreparation } from './recording-preparation.js';

export type RecordingPreparationResult = { supported: true; event: unknown } | { supported: false };

export interface RecordingPreparerHost {
  epoch(): number;
  signal(): AbortSignal;
  fetch(path: string, init: RequestInit, timeout: number): Promise<Response>;
  forgetSource(id: string): void;
  markSourceUnsupported(): void;
}

/** Deduplicates recording preparation and repair per event within one connected-home epoch. */
export class RecordingPreparer {
  private prepared = new Map<string, Promise<RecordingPreparationResult>>();
  private repairing = new Map<string, Promise<RecordingPreparationResult>>();

  constructor(private readonly host: RecordingPreparerHost) {}

  repair(id: string, request: () => Promise<Response>) {
    const known = this.repairing.get(id);
    if (known) return known;
    this.prepared.delete(id);
    this.host.forgetSource(id);
    const task = this.prepare(id, request);
    this.repairing.set(id, task);
    void task
      .finally(() => {
        if (this.repairing.get(id) === task) this.repairing.delete(id);
      })
      .catch(() => {});
    return task;
  }

  prepare(id: string, request?: () => Promise<Response>) {
    const repairing = this.repairing.get(id);
    if (repairing) return repairing;
    const known = this.prepared.get(id);
    if (known) return known;
    const epoch = this.host.epoch();
    const task = (async () => {
      const response = await recordingPreparation(
        request ??
          (() =>
            this.host.fetch(
              `/api/events/${id}/prepare`,
              { headers: { 'X-Haus-Async-Prepare': '1' } },
              30000,
            )),
        this.host.signal(),
      );
      if (epoch !== this.host.epoch()) throw new Error('The connected home changed.');
      if (response.status === 404) {
        this.host.markSourceUnsupported();
        await response.body?.cancel();
        return { supported: false } as const;
      }
      if (!response.ok)
        throw new Error('This recording is still being prepared. Try again shortly.');
      const event = await parseHelperJson(
        response,
        () => 'The recording service returned an unexpected response.',
      );
      if (epoch !== this.host.epoch()) throw new Error('The connected home changed.');
      // Grants obtained before preparation may still point at the legacy source.
      this.host.forgetSource(id);
      return { supported: true, event } as const;
    })().catch((reason) => {
      if (this.prepared.get(id) === task) this.prepared.delete(id);
      throw reason;
    });
    if (this.prepared.size >= 24) this.prepared.delete(this.prepared.keys().next().value!);
    this.prepared.set(id, task);
    return task;
  }

  clear() {
    this.prepared.clear();
    this.repairing.clear();
  }
}
