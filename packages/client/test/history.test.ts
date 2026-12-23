/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** What a device remembers of the history, over a hub that is made up. */
import { expect, it, vi } from 'vitest';
import { historyPoints, parseHistoryRows } from '@haus/core/transport';
import {
  HISTORY_LIMITS,
  HistoryShelf,
  rememberedUntil,
  type HistoryStore,
} from '../src/session/history.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = Date.parse('2026-12-20T12:00:00Z');

function setup() {
  let now = START;
  let saved: string | undefined;
  const store: HistoryStore = {
    read: async () => saved,
    write: async (value) => void (saved = value),
  };
  /** What the hub has, by entity: when and what. */
  const hub = new Map<string, [at: number, state: string][]>();
  const asked: { id: string; from: number; to: number }[] = [];
  const ask = vi.fn(async (message: Record<string, unknown>) => {
    const [id] = message['entity_ids'] as string[];
    const from = Date.parse(String(message['start_time']));
    const to = Date.parse(String(message['end_time']));
    asked.push({ id: id ?? '', from, to });
    const rows = hub.get(id ?? '') ?? [];
    const before = rows.filter(([at]) => at < from).slice(-1);
    return {
      [id ?? '']: [...before, ...rows.filter(([at]) => at >= from && at <= to)].map(([at, s]) => ({
        s,
        lu: at / 1000,
      })),
    };
  });
  const request = (id: string, days = 1) => ({
    type: 'history/history_during_period',
    entity_ids: [id],
    start_time: new Date(now - days * DAY).toISOString(),
    end_time: new Date(now).toISOString(),
    no_attributes: true,
  });
  const states = (answer: unknown, id = 'sensor.t') =>
    historyPoints(parseHistoryRows((answer as Record<string, unknown>)[id])).map(
      ({ state }) => state,
    );
  return {
    hub,
    ask,
    asked,
    request,
    states,
    start: () => new HistoryShelf(store, () => now),
    pass: (ms: number) => (now += ms),
    now: () => now,
    saved: () => saved,
  };
}

it('asks only for what is new, and answers like the hub', async () => {
  const at = setup();
  at.hub.set('sensor.t', [
    [START - 5 * HOUR, '20'],
    [START - HOUR, '21'],
  ]);
  const shelf = at.start();
  expect(at.states(await shelf.read(at.request('sensor.t'), at.ask))).toEqual(['20', '21']);
  at.pass(HOUR);
  at.hub.get('sensor.t')?.push([START + HOUR / 2, '22']);
  const answer = await shelf.read(at.request('sensor.t'), at.ask);
  expect(at.states(answer)).toEqual(['20', '21', '22']);
  expect(rememberedUntil(answer)).toBeUndefined();
  expect(at.asked).toHaveLength(2);
  expect(at.now() - (at.asked[1]?.from ?? 0)).toBeLessThan(2 * HOUR);
});

it('shows what it remembers while the hub is away, and says until when', async () => {
  const at = setup();
  at.hub.set('sensor.t', [[START - HOUR, '21']]);
  await at.start().read(at.request('sensor.t'), at.ask);
  at.pass(3 * HOUR);
  const later = at.start();
  const answer = await later.read(at.request('sensor.t'), undefined);
  expect(at.states(answer)).toEqual(['21']);
  expect(rememberedUntil(answer)).toBe(START - 60_000);
  at.ask.mockRejectedValueOnce(new TypeError('Network request failed'));
  expect(rememberedUntil(await later.read(at.request('sensor.t'), at.ask))).toBe(START - 60_000);
  await expect(later.read(at.request('sensor.other'), undefined)).rejects.toThrow('Reconnect');
  // Nothing of the last day is known any more.
  at.pass(2 * DAY);
  await expect(later.read(at.request('sensor.t'), undefined)).rejects.toThrow('Reconnect');
});

it('shows nothing to somebody who may not see it any more', async () => {
  const at = setup();
  at.hub.set('sensor.t', [[START - HOUR, '21']]);
  const shelf = at.start();
  await shelf.read(at.request('sensor.t'), at.ask);
  at.ask.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 403 }));
  await expect(shelf.read(at.request('sensor.t'), at.ask)).rejects.toThrow('no');
});

it('believes a hub that was set back, and not itself', async () => {
  const at = setup();
  at.hub.set('sensor.t', [
    [START - 3 * DAY, '10'],
    [START - 5 * 60_000, '21'],
  ]);
  const shelf = at.start();
  await shelf.read(at.request('sensor.t', 7), at.ask);
  at.hub.set('sensor.t', [
    [START - 3 * DAY, '11'],
    [START - 4 * 60_000, '19'],
  ]);
  at.pass(60_000);
  expect(at.states(await shelf.read(at.request('sensor.t'), at.ask))).toEqual(['11', '19']);
  expect(at.states(await shelf.read(at.request('sensor.t', 7), at.ask))).toEqual(['11', '19']);
  expect(at.saved()).not.toContain('"21"');
});

it('keeps the week when somebody looks at a day', async () => {
  const at = setup();
  at.hub.set('sensor.t', [
    [START - 5 * DAY, '10'],
    [START - HOUR, '21'],
  ]);
  const shelf = at.start();
  await shelf.read(at.request('sensor.t', 7), at.ask);
  await shelf.read(at.request('sensor.t', 1), at.ask);
  at.pass(HOUR);
  expect(at.states(await shelf.read(at.request('sensor.t', 6), undefined))).toEqual(['10', '21']);
});

it('forgets a device that was removed, what is old and what is too much', async () => {
  const at = setup();
  const shelf = at.start();
  for (let index = 0; index < HISTORY_LIMITS.entities + 5; index++) {
    at.hub.set(`sensor.s${index}`, [[START - HOUR, `${index}`]]);
    await shelf.read(at.request(`sensor.s${index}`), at.ask);
  }
  const kept = () =>
    (JSON.parse(at.saved() ?? '{}') as { kept: [string][] }).kept.map(([id]) => id);
  expect(kept()).toHaveLength(HISTORY_LIMITS.entities);
  expect(kept()).not.toContain('sensor.s0');
  await shelf.read(at.request('sensor.s9'), at.ask, new Set(['sensor.s9', 'sensor.s10']));
  expect(kept().sort()).toEqual(['sensor.s10', 'sensor.s9']);

  const busy = Array.from({ length: 9_000 }, (_, index): [number, string] => [
    START - DAY + index * 9_000,
    `${index}`,
  ]);
  at.hub.set('sensor.busy', busy);
  expect(
    at.states(await shelf.read(at.request('sensor.busy'), at.ask), 'sensor.busy'),
  ).toHaveLength(9_000);
  expect((at.saved() ?? '').length).toBeLessThanOrEqual(HISTORY_LIMITS.size);
  // What did not fit is asked for again, and is not shown as a quiet time.
  await shelf.read(at.request('sensor.busy'), at.ask);
  expect(at.asked.at(-1)?.from).toBe(START - DAY);
});

it('writes nothing after the home was closed', async () => {
  const at = setup();
  at.hub.set('sensor.t', [[START - HOUR, '21']]);
  const shelf = at.start();
  const reading = shelf.read(at.request('sensor.t'), at.ask);
  shelf.close();
  await reading;
  expect(at.saved()).toBeUndefined();
});

it('starts again from a store that is broken', async () => {
  const at = setup();
  const shelf = new HistoryShelf(
    { read: async () => '{"v":1,"kept":[["x",3],7]}', write: async () => undefined },
    at.now,
  );
  at.hub.set('sensor.t', [[START - HOUR, '21']]);
  expect(at.states(await shelf.read(at.request('sensor.t'), at.ask))).toEqual(['21']);
});
