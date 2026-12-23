/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { EMPTY_WRIST, reduceWrist, unanswered, viewWrist } from '../../src/wrist/index.js';
import { SCENARIOS } from './scenarios.js';

function after(name: string) {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error(`There is no scenario "${name}"`);
  const state = scenario.events.reduce(reduceWrist, EMPTY_WRIST);
  const view = viewWrist(state, scenario.look);
  return { state, view, lamp: view.tiles[0], ask: unanswered(state) };
}

describe('a watch', () => {
  it('shows a tap at once and says that it is on its way', () => {
    const { lamp, ask } = after('a tap is on its way');
    expect(lamp).toMatchObject({ on: true, note: 'sending', ready: false });
    expect(ask).toEqual(['a1']);
  });

  it('says that something is done only when the device or the phone says so', () => {
    expect(after('the hub took it').lamp).toMatchObject({ on: true, note: 'sent' });
    expect(after('the lamp says so itself').lamp).toMatchObject({ on: true, note: 'done' });
  });

  it('never sends an order twice, and asks about one that got no answer', () => {
    const gone = after('the phone goes away before the answer');
    expect(gone.ask).toEqual(['a1']);
    expect(after('and nobody can tell what became of it').lamp?.note).toBe('uncertain');
    expect(after('the phone is back and says what became of it').lamp?.note).toBe('done');
    expect(after('a second tap before the answer is the same tap').state.orders).toHaveLength(1);
  });

  it('sends where the crown stopped', () => {
    const { state, lamp } = after('a turn that goes on ends where the crown stops');
    expect(state.orders.map(({ order }) => order.value)).toEqual([60]);
    expect(lamp?.value).toBe(60);
  });

  it('refuses at once what cannot be done now', () => {
    expect(after('nothing waits for a better moment').lamp?.note).toBe('offline');
    expect(after('a guest only looks').lamp).toMatchObject({ note: 'look_only', ready: false });
    expect(after('a door asks first').view.tiles[1]?.note).toBe('ask_first');
    expect(after('and opens after a yes').ask).toEqual(['a1']);
  });

  it('says how old its picture is, and keeps none of a home that was left', () => {
    expect(after('a picture gets old').view).toMatchObject({ age: 'old', minutes: 7 });
    expect(after('a phone that lost the hub says what it remembers').view.age).toBe('old');
    expect(after('nothing stays after signing out').state).toEqual({
      ...EMPTY_WRIST,
      route: 'phone',
    });
  });
});
