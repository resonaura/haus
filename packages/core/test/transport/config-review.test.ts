/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  configFieldLabels,
  deleteDraft,
  reviewConfig,
  saveDraft,
  type EditableConfig,
  type ManagementPort,
  type ManagementRequest,
} from '../../src/transport/index.js';

const scene = {
  id: 'evening',
  name: 'Evening',
  entities: { 'light.sofa': { state: 'on', brightness: 80 }, 'light.desk': 'on' },
};

describe('reviewing an edit against a change by somebody else', () => {
  it('merges fields that only one of them touched', () => {
    const review = reviewConfig(
      'scene',
      scene,
      { ...scene, name: 'Late evening' },
      { ...scene, icon: 'mdi:sofa' },
    );
    expect(review.theirs).toEqual(['icon']);
    expect(review.both).toEqual([]);
    expect(review.merged).toEqual({ ...scene, name: 'Late evening', icon: 'mdi:sofa' });
  });

  it('merges the accessories of a scene one by one', () => {
    const review = reviewConfig(
      'scene',
      scene,
      { ...scene, entities: { ...scene.entities, 'light.desk': 'off' } },
      { ...scene, entities: { 'light.sofa': { state: 'off' }, 'light.desk': 'on' } },
    );
    expect(review.both).toEqual([]);
    expect(review.merged.entities).toEqual({ 'light.sofa': { state: 'off' }, 'light.desk': 'off' });
  });

  it('keeps an accessory removed when either of them removed it', () => {
    const { 'light.desk': _desk, ...sofa } = scene.entities;
    const mine = { ...scene, entities: { ...scene.entities, 'light.sofa': 'off' } };
    const review = reviewConfig('scene', scene, mine, {
      ...scene,
      entities: { 'light.sofa': scene.entities['light.sofa'] },
    });
    expect(review.merged.entities).toEqual({ 'light.sofa': 'off' });
    expect(
      reviewConfig('scene', scene, { ...scene, entities: sofa }, { ...scene, name: 'X' }).merged,
    ).toEqual({ ...scene, name: 'X', entities: sofa });
  });

  it('asks when both changed the same thing, and never guesses at triggers', () => {
    const rule = { alias: 'Hall', triggers: [{ at: '07:00' }], actions: [{ go: 1 }] };
    const review = reviewConfig(
      'automation',
      rule,
      { ...rule, triggers: [{ at: '08:00' }], actions: [{ go: 2 }] },
      { ...rule, triggers: [{ at: '09:00' }] },
    );
    expect(review.theirs).toEqual(['triggers']);
    expect(review.both).toEqual(['triggers']);
    expect(review.merged).toEqual({ ...rule, triggers: [{ at: '09:00' }], actions: [{ go: 2 }] });
    expect(configFieldLabels(['alias', 'triggers', 'trigger', 'x', 'y'])).toEqual([
      'name',
      'triggers',
      'other settings',
    ]);
  });

  it('sees no conflict in the same change made twice, in whatever order its keys are', () => {
    const now = { entities: { 'light.desk': 'on', 'light.sofa': { brightness: 10, state: 'on' } } };
    const mine = {
      entities: { 'light.sofa': { state: 'on', brightness: 10 }, 'light.desk': 'on' },
    };
    expect(reviewConfig('scene', scene, { ...scene, ...mine }, { ...scene, ...now }).both).toEqual(
      [],
    );
  });
});

/** A hub as the client sees it: one revision for everything, or one for every rule. */
class Hub implements ManagementPort {
  readonly rules = new Map<string, EditableConfig>();
  readonly writes: ManagementRequest[] = [];
  private changes = 1;
  constructor(private readonly shared: boolean) {}
  private revision(id: string): string {
    return this.shared ? String(this.changes) : JSON.stringify(this.rules.get(id));
  }
  put(id: string, config: EditableConfig): void {
    this.changes += 1;
    this.rules.set(id, config);
  }
  remove(id: string): void {
    this.changes += 1;
    this.rules.delete(id);
  }
  management<T = unknown>(input: ManagementRequest): Promise<T> {
    return new Promise((resolve) => resolve(this.answer(input) as T));
  }
  private answer(input: ManagementRequest): unknown {
    const id = input.path.split('/').at(-1) ?? '';
    const rule = this.rules.get(id);
    if (input.method === 'GET') {
      if (!rule) throw new Error('Scene configuration was not found on this Hub.');
      return { ...rule, _hausConfigRevision: this.revision(id) };
    }
    if (input.baseRevision !== undefined && input.baseRevision !== this.revision(id))
      throw new Error('The Hub request failed (409: config_revision_conflict).');
    this.writes.push(input);
    if (input.method === 'DELETE') this.remove(id);
    else this.put(id, input.data as EditableConfig);
    return {};
  }
}

describe.each([
  ['a revision for every rule', false],
  ['one revision for the whole hub', true],
])('saving a draft on a hub with %s', (_name, shared) => {
  let hub: Hub;
  let baseRevision: string | undefined;
  beforeEach(async () => {
    hub = new Hub(shared);
    hub.put('evening', scene);
    const read = await hub.management<EditableConfig>({ method: 'GET', path: 'evening' });
    baseRevision = String(read._hausConfigRevision);
  });
  const save = (config: EditableConfig, opened: EditableConfig = scene, base = baseRevision) =>
    saveDraft(hub, 'scene', 'evening', { config, opened, baseRevision: base });

  it('writes it when nobody was faster, also after a change of something else', async () => {
    hub.put('morning', { ...scene, id: 'morning' });
    await expect(save({ ...scene, name: 'Night' })).resolves.toEqual({ kind: 'done' });
    expect(hub.rules.get('evening')?.name).toBe('Night');
    expect(hub.writes).toHaveLength(1);
  });

  it('writes nothing over a change by somebody else, and says what it was', async () => {
    hub.put('evening', { ...scene, icon: 'mdi:sofa' });
    const outcome = await save({ ...scene, name: 'Night' });
    expect(hub.writes).toEqual([]);
    if (outcome.kind !== 'changed') throw new Error(outcome.kind);
    expect(outcome.review.theirs).toEqual(['icon']);
    await expect(save(outcome.review.merged, outcome.now, outcome.baseRevision)).resolves.toEqual({
      kind: 'done',
    });
    expect(hub.rules.get('evening')).toEqual({ ...scene, name: 'Night', icon: 'mdi:sofa' });
  });

  it('does not bring back what somebody removed', async () => {
    hub.remove('evening');
    await expect(save({ ...scene, name: 'Night' })).resolves.toEqual({ kind: 'gone' });
    expect(hub.rules.has('evening')).toBe(false);
  });

  it('asks before it removes something that changed, and is content when it is gone', async () => {
    const draft = { config: scene, opened: scene, baseRevision };
    hub.put('evening', { ...scene, name: 'Theirs' });
    await expect(deleteDraft(hub, 'scene', 'evening', draft)).resolves.toMatchObject({
      kind: 'changed',
      review: { theirs: ['name'] },
    });
    expect(hub.rules.has('evening')).toBe(true);
    hub.remove('evening');
    await expect(deleteDraft(hub, 'scene', 'evening', draft)).resolves.toEqual({ kind: 'done' });
  });
});

it('compares by hand on a system that has no revisions', async () => {
  let current: EditableConfig = { ...scene, name: 'Theirs' };
  const writes: unknown[] = [];
  const port: ManagementPort = {
    management: async <T>({ method, data }: ManagementRequest) => {
      if (method === 'GET') return current as T;
      writes.push(data);
      return {} as T;
    },
  };
  const draft = { config: { ...scene, icon: 'mdi:home' }, opened: scene };
  await expect(saveDraft(port, 'scene', 'evening', draft)).resolves.toMatchObject({
    kind: 'changed',
    review: { theirs: ['name'], both: [] },
  });
  expect(writes).toEqual([]);
  current = scene;
  await expect(saveDraft(port, 'scene', 'evening', draft)).resolves.toEqual({ kind: 'done' });
});
