/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it, vi } from 'vitest';
import {
  WRIST_LIMITS,
  WRIST_SCHEMA,
  WristDesk,
  WristSource,
  type WristGlance,
  type WristOrder,
  type WristPhase,
} from '../../src/wrist/index.js';
import { glance } from './scenarios.js';

const order = (more: Partial<WristOrder> = {}): WristOrder => ({
  schema: WRIST_SCHEMA,
  id: 'a1',
  home: 'k3x9',
  tile: 'light.desk',
  act: 'toggle',
  want: 'on',
  waits: 10_000,
  ...more,
});

function desk(home: () => WristGlance | undefined = () => glance(1)) {
  const carryOut = vi.fn(async (_order: WristOrder): Promise<WristPhase> => 'accepted');
  return { carryOut, desk: new WristDesk({ glance: home, carryOut }) };
}

describe('the desk for orders from a watch', () => {
  it('carries an order out once, however often it comes', async () => {
    const { desk: at, carryOut } = desk();
    const both = await Promise.all([at.take(order()), at.take(order())]);
    expect(both).toEqual([
      { id: 'a1', phase: 'accepted' },
      { id: 'a1', phase: 'accepted' },
    ]);
    expect(await at.take(order())).toEqual({ id: 'a1', phase: 'accepted' });
    expect(await at.about('a1')).toEqual({ id: 'a1', phase: 'accepted' });
    expect(carryOut).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the home is already as the person wants it', async () => {
    const { desk: at, carryOut } = desk(() =>
      glance(1, [
        { ...glance(1).tiles[0]!, on: true, press: { act: 'toggle', label: 'Off', want: 'off' } },
      ]),
    );
    expect(await at.take(order())).toEqual({ id: 'a1', phase: 'confirmed' });
    expect(carryOut).not.toHaveBeenCalled();
  });

  it.each([
    ['late', order(), 10_000],
    ['other_home', order({ home: 'q0' }), 0],
    ['changed', order({ tile: 'light.gone' }), 0],
    ['changed', order({ act: 'press', want: undefined }), 0],
    ['changed', order({ act: 'brightness', want: undefined, value: 140 }), 0],
    ['offline', order({ tile: 'climate.hall' }), 0],
    ['ask_first', order({ tile: 'lock.front', act: 'unlock' }), 0],
  ])('refuses as %s and does nothing', async (reason, wanted, delayed) => {
    const { desk: at, carryOut } = desk();
    expect(await at.take(wanted, delayed)).toEqual({ id: 'a1', phase: 'refused', reason });
    expect(carryOut).not.toHaveBeenCalled();
  });

  it('refuses for a guest, and while the hub is not heard', async () => {
    const guest = desk(() => glance(1, undefined, { control: false }));
    expect(await guest.desk.take(order())).toMatchObject({ reason: 'look_only' });
    const deaf = desk(() => glance(1, undefined, { live: false }));
    expect(await deaf.desk.take(order())).toMatchObject({ reason: 'offline' });
    expect(guest.carryOut).not.toHaveBeenCalled();
    expect(deaf.carryOut).not.toHaveBeenCalled();
  });

  it('says that it cannot tell when the home did not answer, and does not try again', async () => {
    const { desk: at, carryOut } = desk();
    carryOut.mockRejectedValueOnce(new Error('timeout'));
    expect(await at.take(order())).toEqual({ id: 'a1', phase: 'uncertain' });
    expect(await at.take(order())).toEqual({ id: 'a1', phase: 'uncertain' });
    expect(carryOut).toHaveBeenCalledTimes(1);
    expect(await at.about('never-came')).toMatchObject({ phase: 'uncertain', reason: 'unknown' });
  });

  it('leaves alone what is no order, and forgets the oldest ones', async () => {
    const { desk: at } = desk();
    for (const wrong of [
      null,
      'toggle',
      { ...order(), schema: 2 },
      { ...order(), waits: 3_600_000 },
      { ...order(), value: Number.NaN },
      { ...order(), tile: 'x'.repeat(300) },
    ])
      expect(await at.take(wrong)).toBeUndefined();
    for (let index = 0; index <= WRIST_LIMITS.receipts; index++)
      await at.take(order({ id: `n${index}` }));
    expect(await at.about('n0')).toMatchObject({ reason: 'unknown' });
    expect(await at.about('n1')).toMatchObject({ phase: 'accepted' });
  });
});

describe('what serves a watch', () => {
  it('numbers its pictures, and only those that differ', async () => {
    const { source: _source, number: _number, ...picture } = glance(1);
    let now: typeof picture | undefined = picture;
    const source = new WristSource({
      id: 'hub-1',
      picture: () => now,
      carryOut: async () => 'accepted',
    });
    expect((await source.answer({ ask: 'glance' })).glance?.number).toBe(1);
    now = { ...picture };
    expect(source.glance()?.number).toBe(1);
    now = { ...picture, name: 'Дом' };
    expect(source.glance()).toMatchObject({ number: 2, source: 'hub-1', name: 'Дом' });
    now = undefined;
    expect(await source.answer({ ask: 'glance' })).toEqual({ gone: true });
    expect(await source.answer({ ask: 'everything' })).toEqual({});
  });
});
