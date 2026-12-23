/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * E03: a lamp says that it was turned on, an automation runs a scene for three others at once, and
 * one of them is not there. Two phones show the same home afterwards, and both say what is missing.
 */
import type { RunOutcome } from '@haus/core/automation';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TestHub, type Person } from './support/hub.js';
import { Lamp } from './support/lamp.js';

describe('a report, an automation and a scene', () => {
  const lamps: Record<string, Lamp> = {};
  let hub: TestHub;
  let anna: Person;
  let boris: Person;

  const states = ({ home }: Person) => home.home.getSnapshot().snapshot?.states ?? [];
  const shown = (person: Person) =>
    Object.fromEntries(
      states(person)
        .filter(({ entity_id }) => entity_id.startsWith('light.'))
        .map(({ attributes, state }) => [attributes.friendly_name, state]),
    );
  const entity = (person: Person, name: string) =>
    states(person).find(({ attributes }) => attributes.friendly_name === name)?.entity_id ?? '';
  const history = async (person: Person, rule?: string) =>
    (
      await person.home.home.managementPort.management<{ runs: readonly RunOutcome[] }>({
        method: 'GET',
        path: rule ? `haus/runs/${rule}` : 'haus/runs',
      })
    ).runs;
  /** What a run did, by the names that a person knows. */
  const outcomes = (person: Person, run: RunOutcome | undefined) =>
    Object.fromEntries(
      (run?.parts ?? []).map(({ entityId, outcome }) => [
        states(person).find(({ entity_id }) => entity_id === entityId)?.attributes.friendly_name,
        outcome,
      ]),
    );

  beforeAll(async () => {
    hub = await TestHub.open();
    for (const [topic, name] of [
      ['door', 'Door'],
      ['desk', 'Desk'],
      ['shelf', 'Shelf'],
      ['attic', 'Attic'],
    ])
      lamps[topic] = await Lamp.plugIn(hub.broker, { topic, name });
    anna = await hub.letIn();
    boris = await hub.letIn(anna);
    const all = { Door: 'off', Desk: 'off', Shelf: 'off', Attic: 'off' };
    await vi.waitFor(() => expect(shown(boris)).toEqual(all), 5000);

    const { devices } = await hub.api<{
      devices: { name: string; endpoints: { id: string }[] }[];
    }>(anna, 'devices');
    const endpoint = (name: string) =>
      devices.find((device) => device.name === name)?.endpoints[0]?.id;
    await hub.api(anna, 'scenes', {
      id: 'evening',
      name: 'Evening',
      members: ['Desk', 'Attic', 'Shelf'].map((name) => ({
        endpointId: endpoint(name),
        targetState: { on_off: true },
      })),
    });
    await hub.api(anna, 'automations', {
      id: 'arrive',
      name: 'Somebody comes',
      enabled: true,
      triggers: [{ type: 'state', endpointId: endpoint('Door'), property: 'on_off', to: true }],
      actions: [
        { type: 'action', action: { kind: 'activate_scene', payload: { sceneId: 'evening' } } },
      ],
    });
    await vi.waitFor(() => expect(entity(boris, 'Evening')).toBeTruthy(), 5000);
  }, 60_000);

  afterAll(async () => {
    for (const lamp of Object.values(lamps)) await lamp.unplug();
    await hub?.close();
  }, 60_000);

  it('reaches every device that is there, and every phone', async () => {
    await lamps.attic.reach('offline');
    await vi.waitFor(() => expect(shown(boris).Attic).toBe('unavailable'), 5000);
    await lamps.door.say('ON');

    const after = { Door: 'on', Desk: 'on', Shelf: 'on', Attic: 'unavailable' };
    for (const person of [anna, boris])
      await vi.waitFor(() => expect(shown(person)).toEqual(after), 5000);
    expect(lamps.desk.heard).toEqual(['ON']);
    expect(lamps.shelf.heard).toEqual(['ON']);
    // Its broker would have kept this for the day it comes back.
    expect(lamps.attic.heard).toEqual([]);
  }, 30_000);

  it('says of each device how it went, to everybody', async () => {
    for (const person of [anna, boris]) {
      const [scene] = await history(person, 'evening');
      expect(scene).toMatchObject({ status: 'partial', source: { kind: 'scene', id: 'evening' } });
      expect(outcomes(person, scene)).toEqual({ Desk: 'done', Shelf: 'done', Attic: 'offline' });
      const [rule, ...more] = await history(person, 'arrive');
      expect(more).toEqual([]);
      expect(rule).toMatchObject({ status: 'partial', source: { kind: 'automation' } });
      expect(outcomes(person, rule)).toEqual({ Evening: 'failed' });
    }
  });

  it('tells the person who runs a scene what is missing, and nobody else', async () => {
    await anna.home.home.controlDevice(entity(anna, 'Evening'), 'run');
    expect(anna.home.home.getSnapshot().error).toBe('Evening: 2 of 3 done. Attic is offline.');
    expect(boris.home.home.getSnapshot().error).toBeNull();

    anna.home.home.dismissError();
    await lamps.attic.reach('online');
    await vi.waitFor(() => expect(shown(anna).Attic).not.toBe('unavailable'), 5000);
    await anna.home.home.controlDevice(entity(anna, 'Evening'), 'run');
    expect(anna.home.home.getSnapshot().error).toBeNull();
    expect(lamps.attic.heard).toEqual(['ON']);
    for (const person of [anna, boris])
      await vi.waitFor(() => expect(shown(person).Attic).toBe('on'), 5000);
  }, 30_000);
});
