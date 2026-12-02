/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import {
  reconcileDepartures,
  recordUserDismissedLights,
  USER_LIGHT_OFF_HOLD_MS,
  type Departure,
} from '@haus/core/optimistic';

export { recordUserDismissedLights, USER_LIGHT_OFF_HOLD_MS };

function readActiveUserDismissed(
  source: Map<string, number> | undefined,
  now: number,
): ReadonlySet<string> | undefined {
  if (!source || source.size === 0) return undefined;
  const active = new Set<string>();
  for (const [id, expiresAt] of source) {
    if (expiresAt > now) active.add(id);
  }
  return active.size > 0 ? active : undefined;
}

export interface UseOnNowOptions<T> {
  readonly items: readonly T[];
  readonly enabled: boolean;
  readonly getId: (item: T) => string;
  readonly isActive: (item: T) => boolean;
  readonly isAvailable: (item: T) => boolean;
  readonly userDismissedRef?: RefObject<Map<string, number>>;
}

export interface UseOnNowResult<T> {
  readonly items: T[];
  readonly retained: ReadonlySet<string>;
}

/**
 * Shared On Now departure-hold hook across Electron, GPUI, and native clients.
 * Active lights rise into On Now immediately and wait before leaving after turn-off
 * so rapid toggles never yank tiles out from under the pointer.
 */
export function useOnNow<T>({
  items,
  enabled,
  getId,
  isActive,
  isAvailable,
  userDismissedRef,
}: UseOnNowOptions<T>): UseOnNowResult<T> {
  const byId = useMemo(() => new Map(items.map((item) => [getId(item), item])), [items, getId]);
  const [entries, setEntries] = useState<Departure[]>(() =>
    reconcileDepartures(
      [],
      enabled ? items.filter(isActive).map(getId) : [],
      [],
      performance.now(),
    ),
  );

  useLayoutEffect(() => {
    const now = performance.now();
    const userDismissed = enabled
      ? readActiveUserDismissed(userDismissedRef?.current, now)
      : undefined;
    setEntries((previous) =>
      enabled
        ? reconcileDepartures(
            previous,
            items.filter(isActive).map(getId),
            items.filter(isAvailable).map(getId),
            now,
            userDismissed,
          )
        : [],
    );
  }, [items, enabled, getId, isActive, isAvailable, userDismissedRef]);

  useEffect(() => {
    const dismissed = userDismissedRef?.current;
    if (dismissed && dismissed.size > 0) {
      const now = performance.now();
      for (const [id, expiresAt] of dismissed) {
        if (expiresAt <= now) dismissed.delete(id);
      }
      for (const entry of entries) {
        if (entry.phase !== 'present') dismissed.delete(entry.id);
      }
    }
    const until = Math.min(...entries.map((entry) => entry.until));
    if (!Number.isFinite(until)) return;
    const timer = setTimeout(
      () =>
        setEntries((previous) =>
          reconcileDepartures(
            previous,
            items.filter(isActive).map(getId),
            items.filter(isAvailable).map(getId),
            performance.now(),
          ),
        ),
      Math.max(0, until - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [entries, items, getId, isAvailable, isActive, userDismissedRef]);

  useEffect(() => {
    const ref = userDismissedRef;
    if (!enabled) ref?.current.clear();
    return () => {
      ref?.current.clear();
    };
  }, [enabled, userDismissedRef]);

  return {
    items: entries
      .filter((entry) => entry.phase !== 'leaving')
      .flatMap((entry) => byId.get(entry.id) ?? []),
    retained: new Set(entries.map((entry) => entry.id)),
  };
}
