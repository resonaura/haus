/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { readRun, readRuns, type RunOutcome, type StepTarget } from '@haus/core/automation';
import { isRecord } from '../../types.js';
import { buildEndpointEntityMap, type HubAutomationsContext } from '../hub-rules-projection.js';

type Kind = StepTarget['kind'] | RunOutcome['source']['kind'];

/** The entity of an endpoint or a rule. A hub names the one, and this app the other. */
function entities({ getView, getProjected }: HubAutomationsContext) {
  const endpoints = buildEndpointEntityMap(getView().bindings);
  const { sceneByEntity, scriptByEntity, automationByEntity } = getProjected();
  const rules = { scene: sceneByEntity, script: scriptByEntity, automation: automationByEntity };
  return (kind: Kind, id: string): { readonly entityId?: string } => {
    const entityId =
      kind === 'endpoint'
        ? endpoints.get(id)?.entityId
        : [...rules[kind]].find(([, ruleId]) => ruleId === id)?.[0];
    return entityId ? { entityId } : {};
  };
}

function named(ctx: HubAutomationsContext, runs: readonly RunOutcome[]): readonly RunOutcome[] {
  const find = entities(ctx);
  return runs.map((run) => ({
    ...run,
    ...find(run.source.kind, run.source.id),
    parts: run.parts.map((part) => ({
      ...part,
      ...(part.target ? find(part.target.kind, part.target.id) : {}),
    })),
  }));
}

/** What a hub answered when it was told to run something, for a person to read. */
export function runsOf(ctx: HubAutomationsContext, answers: readonly unknown[]) {
  const { scenesById } = ctx.getProjected();
  const runs = answers.map((answer) => {
    const record = isRecord(answer) && isRecord(answer.execution) ? answer.execution : answer;
    const scene = isRecord(record)
      ? scenesById.get(String(record.sourceId ?? record.sceneId))
      : null;
    return readRun(
      record,
      scene?.members.map(({ endpointId }) => endpointId),
    );
  });
  return named(
    ctx,
    runs.filter((run) => run !== undefined),
  );
}

/** The last runs of a rule, or of all of them. A hub in firmware keeps none. */
export async function handleRunsManagement(
  { path, method }: { path?: unknown; method?: unknown },
  ctx: HubAutomationsContext,
): Promise<{ handled: true; result: { runs: readonly RunOutcome[] } } | { handled: false }> {
  const match = /^haus\/runs(?:\/([^/]+))?$/.exec(String(path));
  if (!match) return { handled: false };
  if (method !== undefined && method !== 'GET') throw new Error('Runs are read-only.');
  if (ctx.isEmbedded?.()) return { handled: true, result: { runs: [] } };
  const query = match[1] ? `?sourceId=${match[1]}` : '';
  const answer = await ctx.api(`/api/automations/history${query}`);
  return { handled: true, result: { runs: named(ctx, readRuns(answer)) } };
}
