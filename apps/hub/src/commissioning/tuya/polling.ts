/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HausNetworkScheduler } from '@haus/core';

export interface TuyaAdaptivePollOptions {
  readonly isDestroyed: () => boolean;
  readonly getEntryIds: () => Iterable<string>;
  readonly shouldRunLocally: (entryId: string) => boolean;
  readonly isDisabled: (entryId: string) => boolean;
  readonly scheduler?: HausNetworkScheduler;
  readonly pollIntervalMs: number;
  readonly syncEntry: (entryId: string) => Promise<unknown>;
  readonly setTimer: (timer: NodeJS.Timeout | undefined) => void;
}

export function startTuyaAdaptivePollingLoop(opts: TuyaAdaptivePollOptions): void {
  const scheduleNext = () => {
    if (opts.isDestroyed()) {
      opts.setTimer(undefined);
      return;
    }
    const delayMs = opts.scheduler && !opts.scheduler.isWanOnline() ? 60_000 : opts.pollIntervalMs;
    const timer = setTimeout(() => {
      if (opts.isDestroyed()) return;
      const tasks: Array<Promise<unknown>> = [];
      for (const entryId of opts.getEntryIds()) {
        if (!opts.shouldRunLocally(entryId) || opts.isDisabled(entryId)) continue;
        const job = opts.scheduler
          ? opts.scheduler
              .enqueue({
                id: `tuya:poll:${entryId}:${Date.now()}`,
                kind: 'poll',
                lane: 'cloud',
                priority: 6,
                integrationId: 'tuya',
                endpointId: `tuya:${entryId}`,
                coalesceKey: `tuya:poll:${entryId}`,
                createdAtMs: Date.now(),
                run: () => opts.syncEntry(entryId),
              })
              .catch(() => undefined)
          : opts.syncEntry(entryId);
        tasks.push(job);
      }
      void Promise.allSettled(tasks).finally(() => scheduleNext());
    }, delayMs);
    timer.unref();
    opts.setTimer(timer);
  };
  scheduleNext();
}
