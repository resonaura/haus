/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { canPlace } from './grid.js';
import { normalizeIrCode } from './signal.js';
import {
  DEFAULT_REMOTE_KEY,
  REMOTE_BUTTON_SHAPES,
  REMOTE_LIMITS,
  REMOTE_TONES,
  RING_DIRECTIONS,
  type RemoteBinding,
  type RemoteButtonShape,
  type RemoteItem,
  type RemoteKey,
  type RemoteLayout,
  type RemoteTone,
} from './types.js';

type Dict = Record<string, unknown>;

const isDict = (value: unknown): value is Dict =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ENTITY_PATTERN = /^(scene|automation)\.[a-z0-9_]{1,128}$/;
const ICON_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().slice(0, max);
  return trimmed || undefined;
}

function integer(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

function isTone(value: unknown): value is RemoteTone {
  return (REMOTE_TONES as readonly unknown[]).includes(value);
}

function isShape(value: unknown): value is RemoteButtonShape {
  return (REMOTE_BUTTON_SHAPES as readonly unknown[]).includes(value);
}

function sanitizeBinding(value: unknown): RemoteBinding | undefined {
  if (!isDict(value) || typeof value.entityId !== 'string') return undefined;
  const match = ENTITY_PATTERN.exec(value.entityId);
  if (!match || (value.kind !== 'scene' && value.kind !== 'automation')) return undefined;
  return match[1] === value.kind ? { kind: value.kind, entityId: value.entityId } : undefined;
}

/** Unique canonical codes; also accepts the former single `signal` field. */
function sanitizeSignals(list: unknown, legacy: unknown): string[] {
  const raw = [...(Array.isArray(list) ? list : []), legacy];
  const codes: string[] = [];
  for (const entry of raw) {
    const code = normalizeIrCode(entry);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes.slice(0, REMOTE_LIMITS.maxSignals);
}

export function sanitizeKey(value: unknown): RemoteKey {
  if (!isDict(value)) return DEFAULT_REMOTE_KEY;
  const label = text(value.label, REMOTE_LIMITS.maxLabel);
  const icon = text(value.icon, REMOTE_LIMITS.maxIcon);
  const signals = sanitizeSignals(value.signals, value.signal);
  const binding = sanitizeBinding(value.binding);
  return {
    tone: isTone(value.tone) ? value.tone : 'default',
    ...(label ? { label } : {}),
    ...(icon && ICON_PATTERN.test(icon) ? { icon } : {}),
    ...(signals.length ? { signals } : {}),
    ...(binding ? { binding } : {}),
  };
}

function sanitizeItem(value: unknown): RemoteItem | null {
  if (!isDict(value) || typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) return null;
  const col = integer(value.col, 0, REMOTE_LIMITS.maxColumns - 1);
  const row = integer(value.row, 0, REMOTE_LIMITS.maxRows - 1);
  if (col === null || row === null) return null;
  if (value.type === 'ring') {
    const size = integer(value.size, REMOTE_LIMITS.minRing, REMOTE_LIMITS.maxRing);
    if (size === null) return null;
    const source = isDict(value.keys) ? value.keys : {};
    const keys = Object.fromEntries(
      RING_DIRECTIONS.map((direction) => [direction, sanitizeKey(source[direction])]),
    ) as Record<(typeof RING_DIRECTIONS)[number], RemoteKey>;
    return { type: 'ring', id: value.id, col, row, size, keys };
  }
  if (value.type !== 'button') return null;
  const colSpan = integer(value.colSpan, 1, REMOTE_LIMITS.maxSpan);
  const rowSpan = integer(value.rowSpan, 1, REMOTE_LIMITS.maxSpan);
  if (colSpan === null || rowSpan === null) return null;
  const shape = isShape(value.shape) && value.shape !== 'circle' ? value.shape : undefined;
  return {
    type: 'button',
    id: value.id,
    col,
    row,
    colSpan,
    rowSpan,
    ...(shape ? { shape } : {}),
    key: sanitizeKey(value.key),
  };
}

/** Validates untrusted JSON into a layout; out-of-bounds, overlapping or duplicate items drop. */
export function sanitizeRemote(value: unknown): RemoteLayout | null {
  if (!isDict(value) || typeof value.id !== 'string' || !ID_PATTERN.test(value.id)) return null;
  const columns = integer(value.columns, REMOTE_LIMITS.minColumns, REMOTE_LIMITS.maxColumns);
  const rows = integer(value.rows, REMOTE_LIMITS.minRows, REMOTE_LIMITS.maxRows);
  if (columns === null || rows === null) return null;
  const icon = text(value.icon, REMOTE_LIMITS.maxIcon);
  const deviceId = text(value.deviceId, 128);
  let layout: RemoteLayout = {
    id: value.id,
    name: text(value.name, REMOTE_LIMITS.maxName) ?? 'Remote',
    columns,
    rows,
    items: [],
    ...(icon && ICON_PATTERN.test(icon) ? { icon } : {}),
    ...(deviceId ? { deviceId } : {}),
    ...(value.listen === true ? { listen: true } : {}),
  };
  const raw = Array.isArray(value.items) ? value.items.slice(0, REMOTE_LIMITS.maxItems) : [];
  for (const entry of raw) {
    const item = sanitizeItem(entry);
    if (!item || layout.items.some((existing) => existing.id === item.id)) continue;
    if (canPlace(layout, item)) layout = { ...layout, items: [...layout.items, item] };
  }
  return layout;
}

export function sanitizeRemotes(value: unknown): Record<string, RemoteLayout> {
  if (!isDict(value)) return {};
  const result: Record<string, RemoteLayout> = {};
  for (const [id, entry] of Object.entries(value)) {
    const remote = sanitizeRemote(entry);
    if (remote && remote.id === id) result[id] = remote;
  }
  return result;
}

/** Ordered list for navigation: by name, stable by id. */
export function listRemotes(remotes: Readonly<Record<string, RemoteLayout>> | undefined) {
  return Object.values(remotes ?? {}).sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id.localeCompare(b.id),
  );
}

export function createRemote(id: string, name = 'Remote'): RemoteLayout {
  return { id, name, icon: 'tv', columns: 3, rows: 5, items: [] };
}

/** Collision-resistant id without platform crypto (works on React Native too). */
export function createRemoteItemId(prefix = 'k'): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}${Date.now().toString(36)}${random}`;
}
