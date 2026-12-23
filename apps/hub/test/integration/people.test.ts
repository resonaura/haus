/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * E02: two people with a phone each edit the same home on a real Hub in this process. One of them
 * loses the network, the other changes and removes things, and nothing is lost or brought back
 * without a word.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import {
  deleteDraft,
  readEditableDraft,
  saveDraft,
  type ConfigDraft,
  type EditableConfig,
} from '@haus/core/transport';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MobileHubSessionManager } from '../../../mobile/src/auth/hub-session.js';
import type { MobileHome } from '../../../mobile/src/home/contract.js';
import { createNestApp } from '../../src/nest.js';
import type { MqttService } from '../../src/mqtt/service.js';
import { HAUS_MQTT_SERVICE } from '../../src/mqtt/tokens.js';
import { Lamp } from './support/lamp.js';
import { Phone } from './support/phone.js';

interface Person {
  readonly phone: Phone;
  readonly manager: MobileHubSessionManager;
  readonly home: MobileHome;
}

const RULE = 'hall';
const rule = (change: EditableConfig = {}): EditableConfig => ({
  alias: 'Hall at sunset',
  description: '',
  triggers: [{ trigger: 'sun', event: 'sunset' }],
  conditions: [],
  actions: [{ delay: { seconds: 5 } }],
  mode: 'single',
  ...change,
});

describe('two people in one home', () => {
  let directory: string;
  let app: INestApplication;
  let origin: string;
  let lamp: Lamp;
  let anna: Person;
  let boris: Person;

  async function move(phone: Phone, pair: (manager: MobileHubSessionManager) => Promise<unknown>) {
    const manager = phone.manager();
    await pair(manager);
    const home = phone.open(manager);
    await home.open();
    home.setActive(true);
    return { phone, manager, home };
  }
  const api = async (person: Person, path: string, init: { method?: string; body?: object } = {}) =>
    fetch(`${origin}/api/${path}`, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${person.manager.bearer()?.token}`,
        'content-type': 'application/json',
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  const rules = async () =>
    (
      (await (await api(anna, 'automations')).json()) as {
        automations: Record<'id' | 'name' | 'description' | 'mode', string>[];
      }
    ).automations;
  const port = ({ home }: Person) => home.home.managementPort;
  const open = async (person: Person): Promise<ConfigDraft> => {
    const { config, baseRevision } = await readEditableDraft(port(person), 'automation', RULE);
    return { config, opened: config, baseRevision };
  };
  const save = (person: Person, draft: ConfigDraft, change: EditableConfig) =>
    saveDraft(port(person), 'automation', RULE, {
      ...draft,
      config: { ...draft.config, ...change },
    });
  const names = ({ home }: Person) =>
    home.home.getSnapshot().snapshot?.states.map(({ attributes }) => attributes.friendly_name);
  const areas = ({ home }: Person) =>
    home.home.getSnapshot().snapshot?.areas.map(({ name }) => name);

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'haus-people-'));
    app = await createNestApp({
      dataDirectory: directory,
      env: { ...process.env, HAUS_MQTT_PORT: '0', HAUS_MQTT_ALLOW_ANON: 'true' },
    });
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    lamp = await Lamp.plugIn(app.get<MqttService>(HAUS_MQTT_SERVICE).broker.port);

    anna = await move(new Phone(), (manager) => manager.pairWithHub(origin));
    boris = await move(new Phone(), async (manager) => {
      await expect(manager.pairWithHub(origin)).rejects.toThrow('pairing_code_required');
      const waiting = (await (await api(anna, 'auth/pairing-requests')).json()) as {
        requests: { challengeCode: string }[];
      };
      await manager.pairWithHub(origin, waiting.requests[0].challengeCode);
    });
  }, 60_000);

  afterAll(async () => {
    anna?.home.close();
    boris?.home.close();
    await lamp?.unplug();
    await app?.close();
    rmSync(directory, { recursive: true, force: true });
  }, 60_000);

  it('merges edits of different parts, and tells the second person about the first', async () => {
    await saveDraft(port(anna), 'automation', RULE, { config: rule() });
    await vi.waitFor(() => expect(names(boris)).toContain('Hall at sunset'), 5000);
    const [hers, his] = [await open(anna), await open(boris)];

    await expect(save(anna, hers, { alias: 'Hall in the evening' })).resolves.toEqual({
      kind: 'done',
    });
    const refused = await save(boris, his, { mode: 'restart' });
    if (refused.kind !== 'changed') throw new Error(refused.kind);
    expect(refused.review).toMatchObject({ theirs: ['alias'], both: [] });
    expect(await rules()).toMatchObject([{ name: 'Hall in the evening', mode: 'single' }]);

    await expect(
      saveDraft(port(boris), 'automation', RULE, {
        config: refused.review.merged,
        opened: refused.now,
        baseRevision: refused.baseRevision,
      }),
    ).resolves.toEqual({ kind: 'done' });
    expect(await rules()).toMatchObject([{ name: 'Hall in the evening', mode: 'restart' }]);
  }, 30_000);

  it('switches an automation without putting back what somebody has just changed in it', async () => {
    const id = () =>
      boris.home.home
        .getSnapshot()
        .snapshot?.states.find(({ entity_id }) => entity_id.startsWith('automation.'))?.entity_id;
    boris.phone.loseNetwork();
    await vi.waitFor(() => expect(boris.home.home.getSnapshot().offline).toBe(true), 5000);
    await expect(save(anna, await open(anna), { description: 'Only on workdays' })).resolves.toEqual({
      kind: 'done',
    });
    boris.phone.reachable = true;
    await port(boris).callService?.({
      domain: 'automation',
      service: 'turn_off',
      target: { entity_id: id() },
    });
    expect(await rules()).toMatchObject([
      { name: 'Hall in the evening', description: 'Only on workdays', enabled: false },
    ]);
  }, 30_000);

  it('does not bring back a room or an automation that was removed while a phone was away', async () => {
    const room = await anna.home.home.registry.saveRoom('Study');
    await vi.waitFor(() => expect(areas(boris)).toContain('Study'), 5000);
    const his = await open(boris);
    boris.phone.loseNetwork();
    await vi.waitFor(() => expect(boris.home.home.getSnapshot().offline).toBe(true), 5000);
    await expect(save(boris, his, { alias: 'Mine' })).rejects.toThrow();

    await expect(deleteDraft(port(anna), 'automation', RULE, await open(anna))).resolves.toEqual({
      kind: 'done',
    });
    await anna.home.home.registry.deleteRoom(room.area_id);
    // Nothing was seen of it here yet.
    expect(areas(boris)).toContain('Study');
    boris.phone.reachable = true;

    await expect(save(boris, his, { alias: 'Mine' })).resolves.toEqual({ kind: 'gone' });
    await expect(boris.home.home.registry.saveRoom('Library', room.area_id)).rejects.toThrow();
    expect(await rules()).toEqual([]);
    await vi.waitFor(() => {
      expect(areas(boris)).not.toContain('Study');
      expect(areas(boris)).not.toContain('Library');
      expect(names(boris)).not.toContain('Hall in the evening');
    }, 10_000);
    // What is removed already is what the second person wanted.
    await expect(deleteDraft(port(boris), 'automation', RULE, his)).resolves.toEqual({
      kind: 'done',
    });
  }, 30_000);

  it('serves a client that knows nothing of revisions as before', async () => {
    const body = { id: 'old', name: 'Old', members: [] };
    expect((await api(anna, 'scenes', { method: 'POST', body })).status).toBeLessThan(300);
    const again = { ...body, name: 'Older' };
    expect((await api(boris, 'scenes', { method: 'POST', body: again })).status).toBeLessThan(300);
    const stale = await api(boris, 'scenes/old?ifRevision=0', { method: 'DELETE' });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: 'config_revision_conflict',
      current: { id: 'old', name: 'Older', revision: expect.any(String) },
    });
    expect((await api(boris, 'scenes/old', { method: 'DELETE' })).status).toBe(200);
  });
});
