/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describeRun, type RunOutcome } from '@haus/core/automation';
import type { Snapshot } from '@haus/ha/types';

/** The runs that an answer to a command tells of. Home Assistant says nothing about them. */
export function runsIn(answer: unknown): readonly RunOutcome[] {
  if (typeof answer !== 'object' || answer === null || !('runs' in answer)) return [];
  const { runs } = answer;
  return Array.isArray(runs) ? (runs as readonly RunOutcome[]) : [];
}

const nameIn =
  ({ states }: Snapshot) =>
  (entityId: string): string | undefined => {
    const name = states.find((state) => state.entity_id === entityId)?.attributes.friendly_name;
    return typeof name === 'string' ? name : undefined;
  };

/** What a person has to know after a run: which devices did not follow. Nothing if all of them did. */
export function runNotice(runs: readonly RunOutcome[], snapshot: Snapshot): string | null {
  const nameOf = nameIn(snapshot);
  const lines = runs.flatMap((run) => {
    if (run.status === 'done' || run.status === 'running') return [];
    const { summary, problems } = describeRun(run, nameOf);
    const name = (run.entityId && nameOf(run.entityId)) ?? 'It';
    return [[`${name}: ${summary.toLowerCase()}.`, ...problems.map((line) => `${line}.`)]];
  });
  return lines.length > 0 ? lines.flat().join(' ') : null;
}
