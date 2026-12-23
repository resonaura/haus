/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { StepTarget } from './types.js';

/** How one thing that a run did ended. `unknown` was sent, and nobody can tell what became of it. */
export type PartOutcome =
  'done' | 'failed' | 'timed-out' | 'offline' | 'skipped' | 'cancelled' | 'running' | 'unknown';

export type RunStatus = 'running' | 'done' | 'partial' | 'failed' | 'cancelled' | 'unknown';

export interface RunPart {
  readonly target?: StepTarget;
  /** What the target is called in this home, if it is still in it. */
  readonly entityId?: string;
  readonly outcome: PartOutcome;
}

/** One run of a scene, a script or an automation, from any hub. */
export interface RunOutcome {
  readonly id: string;
  readonly source: { readonly kind: 'scene' | 'script' | 'automation'; readonly id: string };
  readonly entityId?: string;
  readonly startedAt?: string;
  readonly durationMs?: number;
  readonly status: RunStatus;
  /** What it did to devices and what else it started. Waiting and asking are not in it. */
  readonly parts: readonly RunPart[];
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;
/** Nano numbers its things. */
const name = (value: unknown): string | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : text(value);

const STATUS: Readonly<Record<string, RunStatus>> = {
  running: 'running',
  completed: 'done',
  confirmed: 'done',
  acknowledged: 'done',
  partial: 'partial',
  failed: 'failed',
  cancelled: 'cancelled',
};

const PART: Readonly<Record<string, PartOutcome>> = {
  pending: 'running',
  queued: 'running',
  executing: 'running',
  running: 'running',
  completed: 'done',
  confirmed: 'done',
  acknowledged: 'done',
  failed: 'failed',
  rejected: 'failed',
  expired: 'timed-out',
  timed_out: 'timed-out',
  skipped: 'skipped',
  superseded: 'skipped',
  cancelled: 'cancelled',
};

function outcomeOf(step: Record<string, unknown>): PartOutcome {
  const known = PART[String(step.status)] ?? 'unknown';
  if (known !== 'failed') return known;
  // Reasons are for people who read logs. Two of them say what a person can do about it.
  const reason = `${text(step.error) ?? ''} ${text(step.reason) ?? ''}`;
  if (/timed.?out|timeout/i.test(reason)) return 'timed-out';
  return /offline|unavailable|unreachable/i.test(reason) ? 'offline' : 'failed';
}

function targetOf(step: Record<string, unknown>): StepTarget | undefined {
  const target = record(step.target);
  const id = name(target?.id);
  if (id && (target?.kind === 'endpoint' || target?.kind === 'scene' || target?.kind === 'script'))
    return { kind: target.kind, id };
  const device = name(step.deviceId);
  return device ? { kind: 'endpoint', id: device } : undefined;
}

/**
 * Reads the record of a run. `members` are the endpoints of the scene in their order, for a hub that
 * does not name what a step was for.
 */
export function readRun(value: unknown, members: readonly string[] = []): RunOutcome | undefined {
  const run = record(value);
  const id = name(run?.executionId);
  if (!run || !id) return undefined;
  const kind =
    run.sourceKind === 'script' || run.sourceKind === 'automation' ? run.sourceKind : 'scene';
  const parts: RunPart[] = [];
  for (const [index, raw] of (Array.isArray(run.stepResults) ? run.stepResults : []).entries()) {
    const step = record(raw);
    if (!step || (step.stepType !== undefined && step.stepType !== 'action')) continue;
    const member = kind === 'scene' ? members[index] : undefined;
    const target = targetOf(step) ?? (member ? { kind: 'endpoint', id: member } : undefined);
    parts.push({ ...(target ? { target } : {}), outcome: outcomeOf(step) });
  }
  const startedAt = text(run.startedAt);
  return {
    id,
    source: { kind, id: name(run.sourceId) ?? name(run.sceneId) ?? '' },
    ...(startedAt ? { startedAt } : {}),
    ...(typeof run.durationMs === 'number' ? { durationMs: run.durationMs } : {}),
    status: STATUS[String(run.status)] ?? 'unknown',
    parts,
  };
}

/** The records of a history, the newest first. */
export function readRuns(value: unknown): readonly RunOutcome[] {
  const list = record(value)?.history;
  return (Array.isArray(list) ? list : [])
    .map((item) => readRun(item))
    .filter((run) => run !== undefined)
    .reverse();
}

const PROBLEM: Readonly<Partial<Record<PartOutcome, string>>> = {
  failed: 'refused',
  'timed-out': 'did not answer',
  offline: 'is offline',
  cancelled: 'was cancelled',
  unknown: 'may or may not have done it',
};

export interface RunWords {
  /** "2 of 3 done", or one word where there is nothing to count. */
  readonly summary: string;
  /** "Floor fan is offline", one for each that did not do it. */
  readonly problems: readonly string[];
}

/** Says how a run went. `nameOf` gives the name of an entity, or nothing for one that is gone. */
export function describeRun(
  { status, parts }: RunOutcome,
  nameOf: (entityId: string) => string | undefined,
): RunWords {
  const problems = parts.flatMap(({ outcome, entityId, target }) => {
    const words = PROBLEM[outcome];
    if (!words) return [];
    const called = entityId ? nameOf(entityId) : undefined;
    return [`${called ?? (target?.kind === 'scene' ? 'A scene' : 'A device')} ${words}`];
  });
  const done = parts.filter(({ outcome }) => outcome === 'done').length;
  const plain = { running: 'Running', done: 'Done', partial: 'Partly done', failed: 'Failed' };
  const summary =
    status === 'cancelled'
      ? 'Cancelled'
      : status === 'unknown'
        ? 'Unconfirmed'
        : parts.length > 1 && done < parts.length
          ? `${done} of ${parts.length} done`
          : plain[status];
  return { summary, problems };
}
