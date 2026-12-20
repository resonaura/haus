/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '../types.js';

export interface HaRuleMigration {
  readonly sourceEntityId: string;
  readonly sourceEnabled: boolean;
}

export function haMigration(
  body: Record<string, unknown>,
  kind: 'automation' | 'script',
): HaRuleMigration | undefined {
  if (body._hausMigration === undefined) return undefined;
  const migration = isRecord(body._hausMigration) ? body._hausMigration : undefined;
  const pattern = kind === 'automation' ? /^automation\.[a-z0-9_]+$/ : /^script\.[a-z0-9_]+$/;
  if (
    !migration ||
    migration.source !== 'home_assistant' ||
    migration.schemaVersion !== 1 ||
    typeof migration.sourceEntityId !== 'string' ||
    !pattern.test(migration.sourceEntityId) ||
    (kind === 'automation' && typeof migration.sourceEnabled !== 'boolean')
  ) {
    throw new Error('The Home Assistant rule transfer metadata is invalid.');
  }
  return {
    sourceEntityId: migration.sourceEntityId,
    sourceEnabled: migration.sourceEnabled === true,
  };
}

export function ruleRecordArray(
  value: unknown,
  strict: boolean,
  error: string,
): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    if (strict && value.some((item) => !isRecord(item))) throw new Error(error);
    return value.filter(isRecord);
  }
  if (isRecord(value)) return [value];
  if (strict) throw new Error(error);
  return [];
}

export function ruleStepArray(value: unknown, strict: boolean): Record<string, unknown>[] {
  const items = Array.isArray(value) ? value : isRecord(value) ? [value] : undefined;
  if (!items) {
    if (strict) throw new Error('automation_action_required');
    return [];
  }
  return items.flatMap((item) => {
    if (isRecord(item)) return [item];
    if (Array.isArray(item)) return [{ parallel: item }];
    if (strict) throw new Error('unsupported_automation_action');
    return [];
  });
}

export function combineSteps(steps: Record<string, unknown>[]): Record<string, unknown> | null {
  if (steps.length === 0) return null;
  return steps.length === 1 ? (steps[0] ?? null) : { type: 'parallel', steps };
}

export function sceneSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

// The import converters accept richer HA forms and may omit optional fields.
// Check source semantics before conversion as well as the resulting Hub rule.
export function validateCompactDraft(body: Record<string, unknown>, id: string) {
  const only = (record: Record<string, unknown>, allowed: string[]) =>
    Object.keys(record).every((key) => allowed.includes(key));
  const list = (value: unknown): unknown[] =>
    value === undefined ? [] : Array.isArray(value) ? value : [value];
  const single = (value: unknown) =>
    Array.isArray(value) && value.length === 1 ? value[0] : value;
  const entity = (value: unknown) =>
    typeof single(value) === 'string' && !!String(single(value)).trim();

  if (
    !only(body, [
      'id',
      'alias',
      'name',
      'mode',
      'initial_state',
      'description',
      'triggers',
      'trigger',
      'conditions',
      'condition',
      'actions',
      'action',
    ]) ||
    (body.id !== undefined && body.id !== id) ||
    (body.mode !== undefined &&
      body.mode !== 'single' &&
      body.mode !== 'restart' &&
      body.mode !== 'queued') ||
    (body.description !== undefined && body.description !== '') ||
    (body.initial_state !== undefined && typeof body.initial_state !== 'boolean') ||
    ('actions' in body && 'action' in body) ||
    ('conditions' in body && 'condition' in body) ||
    ('triggers' in body && 'trigger' in body)
  )
    throw new Error('unsupported_automation');

  const triggers = list(body.triggers ?? body.trigger);
  if (triggers.length === 0 || triggers.length > 4) throw new Error('unsupported_automation');
  for (const t of triggers) {
    if (!isRecord(t) || ('trigger' in t && 'platform' in t))
      throw new Error('unsupported_automation');
    const kind = t.trigger ?? t.platform;
    if (kind === 'state') {
      if (
        !only(t, ['trigger', 'platform', 'entity_id', 'from', 'to', 'attribute']) ||
        !entity(t.entity_id) ||
        (t.attribute !== undefined &&
          t.attribute !== 'state' &&
          t.attribute !== 'on_off' &&
          t.attribute !== 'power')
      )
        throw new Error('unsupported_automation');
    } else if (kind === 'time') {
      if (!only(t, ['trigger', 'platform', 'at']) || typeof t.at !== 'string')
        throw new Error('unsupported_automation');
    } else {
      throw new Error('unsupported_automation');
    }
  }

  const checkHm = (value: unknown): number => {
    const m = typeof value === 'string' ? /^(\d{2}):(\d{2})(?::00)?$/.exec(value) : null;
    if (!m) throw new Error('unsupported_automation');
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) throw new Error('unsupported_automation');
    return h * 60 + min;
  };
  const checkDelay = (value: unknown): void => {
    if (typeof value === 'number') {
      if (!Number.isInteger(value) || value <= 0) throw new Error('unsupported_automation');
      return;
    }
    if (typeof value === 'string') {
      if (!/^\d{1,2}:\d{2}(?::\d{2})?$/.test(value)) throw new Error('unsupported_automation');
      return;
    }
    if (isRecord(value)) {
      if (
        !only(value, ['hours', 'minutes', 'seconds', 'milliseconds']) ||
        Object.keys(value).length === 0 ||
        Object.values(value).some((v) => typeof v !== 'number' || !Number.isInteger(v) || v < 0)
      )
        throw new Error('unsupported_automation');
      return;
    }
    throw new Error('unsupported_automation');
  };
  const checkCond = (c: unknown): void => {
    if (!isRecord(c)) throw new Error('unsupported_automation');
    const kind = c.condition;
    if (kind === 'state') {
      if (
        !only(c, ['condition', 'entity_id', 'state', 'attribute']) ||
        typeof c.entity_id !== 'string' ||
        !c.entity_id.trim() ||
        (c.attribute !== undefined && c.attribute !== 'state') ||
        (c.state !== 'on' && c.state !== 'off')
      )
        throw new Error('unsupported_automation');
    } else if (kind === 'time') {
      if (
        !only(c, ['condition', 'after', 'before', 'weekday']) ||
        (c.after === undefined && c.before === undefined && c.weekday === undefined)
      )
        throw new Error('unsupported_automation');
      const afterMin = c.after !== undefined ? checkHm(c.after) : 0;
      const beforeMin = c.before !== undefined ? checkHm(c.before) : 0;
      if (c.before !== undefined && beforeMin === 0) throw new Error('unsupported_automation');
      if (beforeMin !== 0 && beforeMin <= afterMin) throw new Error('unsupported_automation');
      let hasWeekdays = false;
      if (c.weekday !== undefined) {
        if (
          !Array.isArray(c.weekday) ||
          c.weekday.length === 0 ||
          c.weekday.some((d) => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)
        )
          throw new Error('unsupported_automation');
        hasWeekdays = true;
      }
      if (afterMin === 0 && beforeMin === 0 && !hasWeekdays)
        throw new Error('unsupported_automation');
    } else if (kind === 'and' || kind === 'or' || kind === 'not') {
      if (
        !only(c, ['condition', 'conditions']) ||
        !Array.isArray(c.conditions) ||
        c.conditions.length === 0
      )
        throw new Error('unsupported_automation');
      for (const child of c.conditions) checkCond(child);
    } else {
      throw new Error('unsupported_automation');
    }
  };
  for (const c of list(body.conditions ?? body.condition)) checkCond(c);

  const steps = list(body.actions ?? body.action);
  if (steps.length === 0 || steps.length > 12) throw new Error('unsupported_automation');
  for (let i = 0; i < steps.length; ++i) {
    const step = steps[i];
    if (!isRecord(step)) throw new Error('unsupported_automation');
    const isLast = i === steps.length - 1;
    if (!isLast) {
      if ('delay' in step && only(step, ['delay'])) {
        checkDelay(step.delay);
        continue;
      }
      if ('condition' in step && only(step, ['condition']) && isRecord(step.condition)) {
        checkCond(step.condition);
        continue;
      }
      throw new Error('unsupported_automation');
    }
    if (
      !only(step, ['action', 'service', 'entity_id', 'target', 'data']) ||
      ('action' in step && 'service' in step) ||
      typeof (step.action ?? step.service) !== 'string' ||
      !/^(scene\.turn_on|(light|switch)\.(turn_on|turn_off))$/.test(
        String(step.action ?? step.service),
      ) ||
      (step.data !== undefined &&
        (!isRecord(step.data) ||
          Object.keys(step.data).some((k) => k !== 'brightness') ||
          ('brightness' in step.data &&
            (String(step.action ?? step.service) !== 'light.turn_on' ||
              typeof step.data.brightness !== 'number' ||
              !Number.isInteger(step.data.brightness) ||
              step.data.brightness < 0 ||
              step.data.brightness > 255)))) ||
      (step.target !== undefined
        ? !isRecord(step.target) ||
          'entity_id' in step ||
          !only(step.target, ['entity_id']) ||
          !entity(step.target.entity_id)
        : !entity(step.entity_id))
    )
      throw new Error('unsupported_automation');
  }
}
