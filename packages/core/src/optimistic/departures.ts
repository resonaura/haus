/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type Departure = {
  readonly id: string;
  readonly phase: 'present' | 'holding' | 'leaving';
  readonly until: number;
};

export const departureDuration = 420;
export const defaultHoldDuration = 850;
export const userClickHoldDuration = 4000;
export const USER_LIGHT_OFF_HOLD_MS = 5000;

export function recordUserDismissedLights(
  target: Map<string, number> | undefined,
  ids: readonly string[],
  now: number = performance.now(),
  holdMs: number = USER_LIGHT_OFF_HOLD_MS,
): void {
  if (!target) return;
  const expiresAt = now + holdMs;
  for (const id of ids) target.set(id, expiresAt);
}

/** Per-visit presentation only: fresh reactivation cancels either stage, never extends an Off hold. */
export function reconcileDepartures(
  previous: readonly Departure[],
  active: readonly string[],
  available: readonly string[],
  now: number,
  userDismissed?: ReadonlySet<string>,
): Departure[] {
  const on = new Set(active);
  const retained = new Set(available);
  const next: Departure[] = previous.flatMap((entry): Departure[] => {
    if (on.delete(entry.id)) return [{ id: entry.id, phase: 'present', until: Infinity }];
    if (entry.phase === 'present') {
      const holdMs = userDismissed?.has(entry.id) ? userClickHoldDuration : defaultHoldDuration;
      return [
        {
          ...entry,
          phase: retained.has(entry.id) ? 'holding' : 'leaving',
          until: now + (retained.has(entry.id) ? holdMs : departureDuration),
        },
      ];
    }
    if (entry.until > now) return [entry];
    return entry.phase === 'holding'
      ? [{ ...entry, phase: 'leaving', until: now + departureDuration }]
      : [];
  });
  return [
    ...next,
    ...Array.from(on, (id): Departure => ({ id, phase: 'present', until: Infinity })),
  ];
}
