/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it } from 'vitest';
import { buildView } from '../../../src/hub/entities.js';
import {
  emptyProjectedRules,
  fetchHubRuleLists,
  projectHubRules,
  rememberFormerEntities,
  ruleOfEntity,
  type HubRuleLists,
} from '../../../src/hub/management/hub-rules-projection.js';

const before: HubRuleLists = {
  scenes: [{ id: 'evening', name: 'Evening', members: [] }],
  scripts: [],
  automations: [{ id: 'hall', name: 'Hall', enabled: true, triggers: [], actions: [] }],
};

it('keeps the rules of a home on the screen when the network goes away while they are read', async () => {
  const api = async (path: string) => {
    if (path !== '/api/scripts') throw new TypeError('Network request failed');
    return { scripts: [{ id: 'bed', name: 'Bed', steps: [] }] };
  };
  await expect(fetchHubRuleLists(api, false, before)).resolves.toEqual({
    ...before,
    scripts: [{ id: 'bed', name: 'Bed', steps: [] }],
  });
});

it('drops rules that the hub says are gone', async () => {
  const api = async (path: string) => ({ [path.slice('/api/'.length)]: [] });
  await expect(fetchHubRuleLists(api, false, before)).resolves.toEqual({
    scenes: [],
    scripts: [],
    automations: [],
  });
});

it('answers to the former name of a rule until the rule is gone or another one has the name', () => {
  const project = (automations: HubRuleLists['automations'], former = emptyProjectedRules()) => {
    const now = projectHubRules({
      view: buildView([], {}, undefined, [], []),
      scenes: [],
      scripts: [],
      automations,
      now: '2026-12-23T00:00:00Z',
    });
    rememberFormerEntities(former, now);
    return now;
  };
  const of = (rules: ReturnType<typeof project>, entity: string) =>
    ruleOfEntity(rules, 'automationByEntity', entity);
  const [hall] = before.automations;
  const renamed = project([{ ...hall, name: 'Night' }], project([hall]));
  expect(renamed.states.map(({ entity_id }) => entity_id)).toEqual(['automation.night']);
  expect(of(renamed, 'automation.hall')).toBe('hall');
  const again = project([{ ...hall, name: 'Late' }], renamed);
  expect([of(again, 'automation.hall'), of(again, 'automation.night')]).toEqual(['hall', 'hall']);
  expect(of(project([], again), 'automation.hall')).toBeUndefined();
  const taken = project(
    [
      { ...hall, name: 'Late' },
      { ...hall, id: 'new' },
    ],
    again,
  );
  expect(of(taken, 'automation.hall')).toBe('new');
});
