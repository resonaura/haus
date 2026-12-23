/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * E06: a device is added, given up, added twice, moved to another address and removed again, by the
 * client of a phone on a real Hub in this process. Who does not run the home cannot do any of it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { invitePerson } from '@haus/core/transport';
import { TestHub, type Person } from './support/hub.js';

interface Step {
  readonly type: string;
  readonly flow_id: string;
  readonly step_id?: string;
  readonly errors?: Readonly<Record<string, string>>;
}

const FLOW = 'config/config_entries/flow';
const router = { name: 'Router', device_type: 'router', host: '127.0.0.1', scheme: 'http', port: 9 };

describe('setting up an integration', () => {
  let hub: TestHub;
  let anna: Person;
  let boris: Person;

  const ask = async (person: Person, method: string, path: string, data?: object) =>
    (await person.home.home.management({ method, path, ...(data ? { data } : {}) })) as Step;
  const begin = (person: Person) => ask(person, 'POST', FLOW, { handler: 'generic_network' });
  const names = ({ home }: Person) =>
    home.home.getSnapshot().snapshot?.devices.map(({ name }) => name) ?? [];
  const entries = async () =>
    (
      await hub.api<{ entries: { entry_id: string; domain: string }[] }>(
        anna,
        'commissioning/integrations',
      )
    ).entries.filter(({ domain }) => domain === 'generic_network');

  beforeAll(async () => {
    hub = await TestHub.open();
    anna = await hub.letIn();
    const invitation = await invitePerson(anna.home.home.managementPort, 'member');
    boris = await hub.join({ ...invitation, hubUrl: hub.origin });
  }, 60_000);
  afterAll(() => hub?.close(), 60_000);

  it('adds nothing when somebody changes their mind', async () => {
    const step = await begin(anna);
    expect(step).toMatchObject({ type: 'form', step_id: 'user' });
    await ask(anna, 'DELETE', `${FLOW}/${step.flow_id}`);
    await expect(ask(anna, 'POST', `${FLOW}/${step.flow_id}`, router)).rejects.toThrow('expired');
    expect(await entries()).toEqual([]);
  }, 30_000);

  it('says what is wrong, then shows the device to everybody', async () => {
    const step = await begin(anna);
    const wrong = await ask(anna, 'POST', `${FLOW}/${step.flow_id}`, { ...router, host: '' });
    expect(wrong).toMatchObject({ type: 'form', errors: { host: expect.any(String) } });
    const done = await ask(anna, 'POST', `${FLOW}/${step.flow_id}`, router);
    expect(done.type).toBe('create_entry');
    expect(await entries()).toHaveLength(1);
    for (const person of [anna, boris])
      await vi.waitFor(() => expect(names(person)).toContain('Router'), 5000);
  }, 30_000);

  it('does not add the same device twice', async () => {
    const step = await begin(anna);
    const again = await ask(anna, 'POST', `${FLOW}/${step.flow_id}`, { ...router, name: 'Other' });
    expect(again).toMatchObject({ type: 'form', errors: { host: expect.any(String) } });
    expect(await entries()).toHaveLength(1);
  }, 30_000);

  it('moves it to another address, and keeps it the same device', async () => {
    const [entry] = await entries();
    const step = await ask(anna, 'POST', FLOW, {
      handler: 'generic_network',
      entry_id: entry?.entry_id,
    });
    const moved = await ask(anna, 'POST', `${FLOW}/${step.flow_id}`, { ...router, port: 10 });
    expect(moved.type).not.toBe('form');
    expect((await entries()).map(({ entry_id }) => entry_id)).toEqual([entry?.entry_id]);
    // The address it has now is taken.
    const next = await begin(anna);
    const back = await ask(anna, 'POST', `${FLOW}/${next.flow_id}`, { ...router, port: 10 });
    expect(back).toMatchObject({ type: 'form', errors: { host: expect.any(String) } });
    await ask(anna, 'DELETE', `${FLOW}/${next.flow_id}`);
  }, 30_000);

  it('lets nobody else set up or remove anything, and says so', async () => {
    const [entry] = await entries();
    await expect(begin(boris)).rejects.toMatchObject({ status: 403 });
    await expect(
      ask(boris, 'DELETE', `config/config_entries/entry/${entry?.entry_id}`),
    ).rejects.toMatchObject({ status: 403 });
    expect(await entries()).toHaveLength(1);
  }, 30_000);

  it('removes it for everybody, and does not mind when it is gone already', async () => {
    const [entry] = await entries();
    const path = `config/config_entries/entry/${entry?.entry_id}`;
    await ask(anna, 'DELETE', path);
    expect(await entries()).toEqual([]);
    for (const person of [anna, boris])
      await vi.waitFor(() => expect(names(person)).not.toContain('Router'), 5000);
    await expect(ask(anna, 'DELETE', path)).resolves.toBeDefined();
  }, 30_000);
});
