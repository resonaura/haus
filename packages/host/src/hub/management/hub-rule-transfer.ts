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
  const single = (value: unknown) =>
    Array.isArray(value) && value.length === 1 ? value[0] : value;
  const entity = (value: unknown) =>
    typeof single(value) === 'string' && !!String(single(value)).trim();
  const trigger: unknown = single(body.triggers ?? body.trigger);
  const step: unknown = single(body.actions ?? body.action);
  const conditions = body.conditions ?? body.condition;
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
    (body.mode !== undefined && body.mode !== 'single') ||
    (body.description !== undefined && body.description !== '') ||
    (body.initial_state !== undefined && typeof body.initial_state !== 'boolean') ||
    (conditions !== undefined && (!Array.isArray(conditions) || conditions.length !== 0)) ||
    ('actions' in body && 'action' in body) ||
    ('conditions' in body && 'condition' in body) ||
    ('triggers' in body && 'trigger' in body) ||
    !isRecord(trigger) ||
    !only(trigger, ['trigger', 'platform', 'entity_id', 'to', 'attribute']) ||
    ('trigger' in trigger && 'platform' in trigger) ||
    (trigger.trigger ?? trigger.platform) !== 'state' ||
    !entity(trigger.entity_id) ||
    (trigger.attribute !== undefined &&
      trigger.attribute !== 'state' &&
      trigger.attribute !== 'on_off') ||
    !isRecord(step) ||
    !only(step, ['action', 'service', 'entity_id', 'target', 'data']) ||
    ('action' in step && 'service' in step) ||
    typeof (step.action ?? step.service) !== 'string' ||
    !/^(scene\.turn_on|(light|switch)\.turn_(on|off))$/.test(String(step.action ?? step.service)) ||
    (step.data !== undefined && (!isRecord(step.data) || Object.keys(step.data).length > 0)) ||
    (step.target !== undefined
      ? !isRecord(step.target) ||
        'entity_id' in step ||
        !only(step.target, ['entity_id']) ||
        !entity(step.target.entity_id)
      : !entity(step.entity_id))
  )
    throw new Error('unsupported_automation');
}
