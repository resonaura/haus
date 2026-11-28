/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useState } from 'react';
import { rgba } from '../../ir/geometry.js';
import { Text } from '../../primitives/elements.js';

/** Age of the last successfully displayed snapshot, not the last polling attempt. */
export function snapshotAgeSeconds(updatedAt: number, now: number): number | undefined {
  return updatedAt > 0 && Number.isFinite(updatedAt) && Number.isFinite(now)
    ? Math.max(0, Math.floor((now - updatedAt) / 1000))
    : undefined;
}

/** One compact unit keeps old-frame badges readable without widening camera tiles. */
export function formatSnapshotAge(seconds: number): string {
  for (const [duration, suffix] of [
    [365 * 86_400, 'y'],
    [30 * 86_400, 'mo'],
    [86_400, 'd'],
    [3600, 'h'],
    [60, 'm'],
  ] as const) {
    if (seconds >= duration) return `${Math.floor(seconds / duration)}${suffix}`;
  }
  return `${Math.max(0, Math.floor(seconds))}s`;
}

const ageListeners = new Set<(now: number) => void>();
let ageTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleAgeTick(): void {
  if (ageTimer !== undefined || ageListeners.size === 0) return;
  ageTimer = setTimeout(
    () => {
      ageTimer = undefined;
      const now = Date.now();
      for (const fn of ageListeners) fn(now);
      scheduleAgeTick();
    },
    Math.max(16, 1000 - (Date.now() % 1000)),
  );
}

function subscribeAgeClock(fn: (now: number) => void): () => void {
  ageListeners.add(fn);
  scheduleAgeTick();
  return () => {
    ageListeners.delete(fn);
    if (ageListeners.size === 0 && ageTimer !== undefined) {
      clearTimeout(ageTimer);
      ageTimer = undefined;
    }
  };
}

const AGE_TEXT_STYLE = {
  typography: { color: rgba(248, 248, 248, 0.94), tabularNums: true },
} as const;

export function SnapshotAge({ updatedAt }: { readonly updatedAt: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!updatedAt) return;
    setNow(Date.now());
    return subscribeAgeClock((tick) => {
      setNow((prev) => {
        const a = snapshotAgeSeconds(updatedAt, Math.max(prev, updatedAt));
        const b = snapshotAgeSeconds(updatedAt, Math.max(tick, updatedAt));
        return a !== undefined && b !== undefined && formatSnapshotAge(a) === formatSnapshotAge(b)
          ? prev
          : tick;
      });
    });
  }, [updatedAt]);
  const seconds = snapshotAgeSeconds(updatedAt, Math.max(now, updatedAt));
  if (seconds === undefined) {
    return (
      <Text size={10} weight={500} style={AGE_TEXT_STYLE}>
        —
      </Text>
    );
  }
  return (
    <Text
      semantic="time"
      dateTime={new Date(updatedAt).toISOString()}
      title={`${seconds} seconds since Haus received the snapshot`}
      size={10}
      weight={500}
      style={AGE_TEXT_STYLE}
    >
      {formatSnapshotAge(seconds)}
    </Text>
  );
}
