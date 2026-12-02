/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  DEFAULT_REMOTE_KEY,
  REMOTE_LIMITS,
  RING_DIRECTIONS,
  type RemoteButtonShape,
  type RemoteItem,
  type RemoteKey,
  type RemoteKeyRef,
  type RemoteLayout,
  type RingDirection,
} from './types.js';

export interface GridSpan {
  readonly colSpan: number;
  readonly rowSpan: number;
}

export interface GridCell {
  readonly col: number;
  readonly row: number;
}

export function itemSpan(item: RemoteItem): GridSpan {
  return item.type === 'ring'
    ? { colSpan: item.size, rowSpan: item.size }
    : { colSpan: item.colSpan, rowSpan: item.rowSpan };
}

export function itemCovers(item: RemoteItem, col: number, row: number): boolean {
  const { colSpan, rowSpan } = itemSpan(item);
  return col >= item.col && col < item.col + colSpan && row >= item.row && row < item.row + rowSpan;
}

function overlaps(a: RemoteItem, b: RemoteItem): boolean {
  const spanA = itemSpan(a);
  const spanB = itemSpan(b);
  return (
    a.col < b.col + spanB.colSpan &&
    b.col < a.col + spanA.colSpan &&
    a.row < b.row + spanB.rowSpan &&
    b.row < a.row + spanA.rowSpan
  );
}

function inBounds(layout: Pick<RemoteLayout, 'columns' | 'rows'>, item: RemoteItem): boolean {
  const { colSpan, rowSpan } = itemSpan(item);
  return (
    item.col >= 0 &&
    item.row >= 0 &&
    item.col + colSpan <= layout.columns &&
    item.row + rowSpan <= layout.rows
  );
}

/** True when the item is inside the grid and collides with nothing except `item.id` itself. */
export function canPlace(layout: RemoteLayout, item: RemoteItem): boolean {
  return (
    inBounds(layout, item) &&
    layout.items.every((other) => other.id === item.id || !overlaps(other, item))
  );
}

export function itemAt(layout: RemoteLayout, col: number, row: number): RemoteItem | undefined {
  return layout.items.find((item) => itemCovers(item, col, row));
}

export interface PlacementOption {
  readonly type: 'button' | 'ring';
  readonly size: number;
  readonly label: string;
  readonly fits: boolean;
  readonly reason?: string;
}

function placementFailureReason(
  layout: RemoteLayout,
  probe: RemoteItem,
  colSpan: number,
  rowSpan: number,
): string | undefined {
  if (probe.col < 0 || probe.row < 0) return 'outside grid';
  const overRight = probe.col + colSpan > layout.columns;
  const overBottom = probe.row + rowSpan > layout.rows;
  if (overRight && overBottom) return 'exceeds right & bottom edges';
  if (overRight) return 'exceeds right edge';
  if (overBottom) return 'exceeds bottom edge';
  if (layout.items.some((other) => overlaps(other, probe))) return 'overlaps existing key';
  if (layout.items.length >= REMOTE_LIMITS.maxItems) return 'max keys reached';
  return undefined;
}

/** Placement choices at `(col, row)` with explicit fit status and human-readable blockers. */
export function placementOptionsAt(
  layout: RemoteLayout,
  col: number,
  row: number,
): PlacementOption[] {
  const candidates: { type: 'button' | 'ring'; size: number; label: string }[] = [
    { type: 'button', size: 1, label: 'Button (1×1)' },
  ];
  for (let size = REMOTE_LIMITS.minRing; size <= REMOTE_LIMITS.maxRing; size += 1) {
    candidates.push({ type: 'ring', size, label: `Ring pad (${size}×${size})` });
  }
  return candidates.map(({ type, size, label }) => {
    const probe: RemoteItem =
      type === 'button'
        ? { type: 'button', id: '', col, row, colSpan: 1, rowSpan: 1, key: DEFAULT_REMOTE_KEY }
        : { type: 'ring', id: '', col, row, size, keys: emptyRingKeys() };
    const reason = placementFailureReason(layout, probe, size, size);
    return {
      type,
      size,
      label,
      fits: reason === undefined,
      ...(reason ? { reason } : {}),
    };
  });
}

/** First free anchor, scanning rows top-to-bottom, that fits the requested span. */
export function firstFreeCell(layout: RemoteLayout, span: GridSpan): GridCell | null {
  for (let row = 0; row + span.rowSpan <= layout.rows; row++) {
    for (let col = 0; col + span.colSpan <= layout.columns; col++) {
      const probe: RemoteItem = {
        type: 'button',
        id: '',
        col,
        row,
        ...span,
        key: DEFAULT_REMOTE_KEY,
      };
      if (layout.items.every((other) => !overlaps(other, probe))) return { col, row };
    }
  }
  return null;
}

function withItems(layout: RemoteLayout, items: readonly RemoteItem[]): RemoteLayout {
  return { ...layout, items };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function addButton(
  layout: RemoteLayout,
  id: string,
  at?: GridCell,
  key: RemoteKey = DEFAULT_REMOTE_KEY,
): RemoteLayout | null {
  if (layout.items.length >= REMOTE_LIMITS.maxItems) return null;
  const cell = at ?? firstFreeCell(layout, { colSpan: 1, rowSpan: 1 });
  if (!cell) return null;
  const item: RemoteItem = { type: 'button', id, ...cell, colSpan: 1, rowSpan: 1, key };
  return canPlace(layout, item) ? withItems(layout, [...layout.items, item]) : null;
}

export function emptyRingKeys(): Record<RingDirection, RemoteKey> {
  return Object.fromEntries(
    RING_DIRECTIONS.map((direction) => [direction, DEFAULT_REMOTE_KEY]),
  ) as Record<RingDirection, RemoteKey>;
}

export function addRing(
  layout: RemoteLayout,
  id: string,
  size: number = REMOTE_LIMITS.minRing,
  at?: GridCell,
): RemoteLayout | null {
  if (layout.items.length >= REMOTE_LIMITS.maxItems) return null;
  const clamped = clamp(size, REMOTE_LIMITS.minRing, REMOTE_LIMITS.maxRing);
  const cell = at ?? firstFreeCell(layout, { colSpan: clamped, rowSpan: clamped });
  if (!cell) return null;
  const item: RemoteItem = { type: 'ring', id, ...cell, size: clamped, keys: emptyRingKeys() };
  return canPlace(layout, item) ? withItems(layout, [...layout.items, item]) : null;
}

export function removeItem(layout: RemoteLayout, id: string): RemoteLayout {
  return withItems(
    layout,
    layout.items.filter((item) => item.id !== id),
  );
}

function replaceItem(layout: RemoteLayout, next: RemoteItem): RemoteLayout | null {
  if (!layout.items.some((item) => item.id === next.id) || !canPlace(layout, next)) return null;
  return withItems(
    layout,
    layout.items.map((item) => (item.id === next.id ? next : item)),
  );
}

export function moveItem(
  layout: RemoteLayout,
  id: string,
  col: number,
  row: number,
): RemoteLayout | null {
  const item = layout.items.find((candidate) => candidate.id === id);
  return item ? replaceItem(layout, { ...item, col, row }) : null;
}

/** Resizes a button's span or a ring's diameter; the grid anchor stays put. */
export function resizeItem(layout: RemoteLayout, id: string, span: GridSpan): RemoteLayout | null {
  const item = layout.items.find((candidate) => candidate.id === id);
  if (!item) return null;
  if (item.type === 'ring') {
    return replaceItem(layout, {
      ...item,
      size: clamp(span.colSpan, REMOTE_LIMITS.minRing, REMOTE_LIMITS.maxRing),
    });
  }
  return replaceItem(layout, {
    ...item,
    colSpan: clamp(span.colSpan, 1, REMOTE_LIMITS.maxSpan),
    rowSpan: clamp(span.rowSpan, 1, REMOTE_LIMITS.maxSpan),
  });
}

/** Changes grid dimensions; refuses when an existing item would be cut off. */
export function resizeGrid(
  layout: RemoteLayout,
  columns: number,
  rows: number,
): RemoteLayout | null {
  const next = {
    ...layout,
    columns: clamp(columns, REMOTE_LIMITS.minColumns, REMOTE_LIMITS.maxColumns),
    rows: clamp(rows, REMOTE_LIMITS.minRows, REMOTE_LIMITS.maxRows),
  };
  return next.items.every((item) => inBounds(next, item)) ? next : null;
}

export function getKey(layout: RemoteLayout, ref: RemoteKeyRef): RemoteKey | undefined {
  const item = layout.items.find((candidate) => candidate.id === ref.itemId);
  if (!item) return undefined;
  if (item.type === 'button') return ref.direction ? undefined : item.key;
  return ref.direction ? item.keys[ref.direction] : undefined;
}

export function updateButtonShape(
  layout: RemoteLayout,
  id: string,
  shape: RemoteButtonShape,
): RemoteLayout {
  return withItems(
    layout,
    layout.items.map((item) => {
      if (item.id !== id || item.type !== 'button') return item;
      if (shape === 'circle') {
        const { shape: _removed, ...rest } = item;
        return rest;
      }
      return { ...item, shape };
    }),
  );
}

export function updateKey(
  layout: RemoteLayout,
  ref: RemoteKeyRef,
  patch: Partial<RemoteKey> | ((key: RemoteKey) => RemoteKey),
): RemoteLayout {
  const apply = (key: RemoteKey): RemoteKey =>
    typeof patch === 'function' ? patch(key) : { ...key, ...patch };
  return withItems(
    layout,
    layout.items.map((item) => {
      if (item.id !== ref.itemId) return item;
      if (item.type === 'button') return ref.direction ? item : { ...item, key: apply(item.key) };
      if (!ref.direction) return item;
      return { ...item, keys: { ...item.keys, [ref.direction]: apply(item.keys[ref.direction]) } };
    }),
  );
}

export interface RemoteKeyEntry {
  readonly ref: RemoteKeyRef;
  readonly key: RemoteKey;
}

export function keyEntries(layout: RemoteLayout): RemoteKeyEntry[] {
  return layout.items.flatMap((item): RemoteKeyEntry[] =>
    item.type === 'button'
      ? [{ ref: { itemId: item.id }, key: item.key }]
      : RING_DIRECTIONS.map((direction) => ({
          ref: { itemId: item.id, direction },
          key: item.keys[direction],
        })),
  );
}

/** Keys that fire for a received code (several keys may share one code). */
export function keysForSignal(layout: RemoteLayout, code: string): RemoteKeyEntry[] {
  return keyEntries(layout).filter((entry) => entry.key.signals?.includes(code));
}

export function sameKeyRef(a: RemoteKeyRef | null | undefined, b: RemoteKeyRef | null | undefined) {
  return Boolean(a && b && a.itemId === b.itemId && a.direction === b.direction);
}

/**
 * Crops the layout to the bounding box of its items so the viewer centres whatever the user
 * placed: a lone button renders as a lone centred button instead of a corner of an empty grid.
 */
export function trimLayout(layout: RemoteLayout): RemoteLayout {
  if (!layout.items.length) return { ...layout, columns: 1, rows: 1 };
  let minCol = Infinity;
  let minRow = Infinity;
  let maxCol = 0;
  let maxRow = 0;
  for (const item of layout.items) {
    const { colSpan, rowSpan } = itemSpan(item);
    minCol = Math.min(minCol, item.col);
    minRow = Math.min(minRow, item.row);
    maxCol = Math.max(maxCol, item.col + colSpan);
    maxRow = Math.max(maxRow, item.row + rowSpan);
  }
  return {
    ...layout,
    columns: maxCol - minCol,
    rows: maxRow - minRow,
    items: layout.items.map((item) => ({
      ...item,
      col: item.col - minCol,
      row: item.row - minRow,
    })),
  };
}

export interface SignalConflict {
  readonly remoteId: string;
  readonly remoteName: string;
  readonly ref: RemoteKeyRef;
  readonly label: string;
  readonly code: string;
  /** True when the other key lives in the very same remote. */
  readonly sameRemote: boolean;
}

/**
 * Other keys that already use any of `codes`. Several remotes often share a code (universal
 * remotes, clones), so the editor warns instead of forbidding: every listening match runs.
 */
export function findSignalConflicts(
  remotes: readonly RemoteLayout[],
  current: { readonly remoteId: string; readonly ref: RemoteKeyRef },
  codes: readonly string[],
): SignalConflict[] {
  const conflicts: SignalConflict[] = [];
  for (const remote of remotes) {
    for (const entry of keyEntries(remote)) {
      const isSelf = remote.id === current.remoteId && sameKeyRef(entry.ref, current.ref);
      const shared = codes.find((code) => entry.key.signals?.includes(code));
      if (isSelf || !shared) continue;
      const item = remote.items.find((candidate) => candidate.id === entry.ref.itemId);
      conflicts.push({
        remoteId: remote.id,
        remoteName: remote.name,
        ref: entry.ref,
        label:
          entry.key.label ||
          (item?.type === 'ring' && entry.ref.direction ? `Ring ${entry.ref.direction}` : 'Button'),
        code: shared,
        sameRemote: remote.id === current.remoteId,
      });
    }
  }
  return conflicts;
}
