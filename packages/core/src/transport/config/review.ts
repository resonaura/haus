/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { EditableConfig, EditableKind } from '../config-editor.js';

const CONFLICT = 'config_revision_conflict';

/** Somebody else changed or removed what this change was based on. Nothing was written. */
export class ConfigConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super(CONFLICT, options);
    this.name = 'ConfigConflictError';
  }
}

/**
 * Errors lose their class between processes, so the code counts as well: in the message, or in the
 * answer of the hub that a transport keeps beside its status.
 */
export function isConfigConflict(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;
  if (reason.message.includes(CONFLICT)) return true;
  const detail: unknown = Reflect.get(reason, 'detail');
  return Boolean(detail) && typeof detail === 'object' && detail !== null && 'error' in detail
    ? detail.error === CONFLICT
    : false;
}

export function canonicalConfigJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    Boolean(item) && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as object).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}

export interface ConfigReview {
  /** Fields that somebody else changed since the draft was opened. */
  readonly theirs: readonly string[];
  /** Fields that both changed, each in its own way. */
  readonly both: readonly string[];
  /** Their version with the changes of the draft. Whole only when `both` is empty. */
  readonly merged: EditableConfig;
}

const LABELS: Readonly<Record<string, string>> = {
  name: 'name',
  alias: 'name',
  description: 'description',
  icon: 'icon',
  room_id: 'room',
  entities: 'accessories',
  trigger: 'triggers',
  triggers: 'triggers',
  condition: 'conditions',
  conditions: 'conditions',
  action: 'actions',
  actions: 'actions',
  mode: 'run mode',
  initial_state: 'on or off',
};

/** Words for the fields of a review, in the order given and each once. */
export function configFieldLabels(fields: readonly string[]): string[] {
  return [...new Set(fields.map((field) => LABELS[field] ?? 'other settings'))];
}

/**
 * Compares three versions of a scene or an automation: as it was opened, as it was edited here, and
 * as it is on the hub now. A field is the smallest part that is merged. Two edits of the triggers
 * can each make sense and make none together, so they are for a person to choose from. Accessories
 * of a scene do not depend on each other and are merged one by one.
 */
export function reviewConfig(
  kind: EditableKind,
  opened: EditableConfig,
  mine: EditableConfig,
  now: EditableConfig,
): ConfigReview {
  const merged: EditableConfig = { ...now };
  const theirs: string[] = [];
  const both: string[] = [];
  const same = (a: unknown, b: unknown) => canonicalConfigJson(a) === canonicalConfigJson(b);
  for (const field of new Set([
    ...Object.keys(opened),
    ...Object.keys(mine),
    ...Object.keys(now),
  ])) {
    const changedHere = !same(opened[field], mine[field]);
    const changedThere = !same(opened[field], now[field]);
    if (changedThere) theirs.push(field);
    if (!changedHere || same(mine[field], now[field])) continue;
    if (!changedThere) put(merged, field, mine[field]);
    else if (kind === 'scene' && field === 'entities') {
      const entities = mergeEntities(opened[field], mine[field], now[field]);
      if (entities) merged[field] = entities;
      else both.push(field);
    } else both.push(field);
  }
  return { theirs, both, merged };
}

function put(config: EditableConfig, field: string, value: unknown): void {
  if (value === undefined) delete config[field];
  else config[field] = value;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};

/** The accessories of both edits, or nothing when both changed the same accessory differently. */
function mergeEntities(
  opened: unknown,
  mine: unknown,
  now: unknown,
): Record<string, unknown> | undefined {
  const [before, here, there] = [record(opened), record(mine), record(now)];
  const merged = { ...there };
  for (const id of new Set([...Object.keys(before), ...Object.keys(here)])) {
    const [was, wanted, is] = [before[id], here[id], there[id]].map(canonicalConfigJson);
    if (wanted === was || wanted === is) continue;
    if (is !== was) return undefined;
    put(merged, id, here[id]);
  }
  return merged;
}
