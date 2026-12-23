/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** What happens to a watch, step by step. The apps for the wrist are tested with the outcome. */

import {
  EMPTY_WRIST,
  reduceWrist,
  turnDial,
  unanswered,
  viewWrist,
  WRIST_SCHEMA,
  type WristDial,
  type WristEvent,
  type WristGlance,
  type WristTile,
} from '../../src/wrist/index.js';

const lamp: WristTile = {
  id: 'light.desk',
  name: 'Desk lamp',
  room: 'Office',
  icon: 'light',
  text: 'Off',
  on: false,
  live: true,
  press: { act: 'toggle', label: 'Turn on', want: 'on' },
  dial: { act: 'brightness', label: 'Brightness', value: 0, min: 0, max: 100, step: 10, unit: '%' },
};
const door: WristTile = {
  id: 'lock.front',
  name: 'Парадная дверь',
  icon: 'lock',
  text: 'Locked',
  on: false,
  live: true,
  press: { act: 'unlock', label: 'Unlock', want: 'on', ask: true },
};
const evening: WristTile = {
  id: 'scene.evening',
  name: 'Evening',
  icon: 'scene',
  text: '',
  on: false,
  live: true,
  press: { act: 'run', label: 'Run' },
};
const heater: WristTile = {
  id: 'climate.hall',
  name: 'Hall',
  icon: 'climate',
  text: 'Unavailable',
  on: false,
  live: false,
};

export const glance = (
  number: number,
  tiles: readonly WristTile[] = [lamp, door, evening, heater],
  more: Partial<WristGlance> = {},
): WristGlance => ({
  schema: WRIST_SCHEMA,
  source: 'phone-1',
  number,
  home: 'k3x9',
  name: 'Home',
  control: true,
  live: true,
  tiles,
  favorites: ['light.desk', 'lock.front'],
  scenes: ['scene.evening'],
  rooms: [{ id: 'office', name: 'Office', tiles: ['light.desk'] }],
  alerts: [],
  lightsOn: tiles.filter(({ icon, on }) => icon === 'light' && on).length,
  ...more,
});

const lit: WristTile = {
  ...lamp,
  text: 'On, 59%',
  on: true,
  press: { act: 'toggle', label: 'Turn off', want: 'off' },
  dial: {
    act: 'brightness',
    label: 'Brightness',
    value: 59,
    min: 0,
    max: 100,
    step: 10,
    unit: '%',
  },
};
const near = (at: number): WristEvent => ({ type: 'route', route: 'phone', at });
const start = (at = 1_000): readonly WristEvent[] => [
  near(at),
  { type: 'glance', glance: glance(1), at },
];
const tap = (at: number, tile = 'light.desk', id = 'a1'): WristEvent => ({
  type: 'order',
  id,
  tile,
  at,
});

/** What happens, and when the watch is looked at. */
export const SCENARIOS: Readonly<
  Record<string, { readonly events: readonly WristEvent[]; readonly look: number }>
> = {
  'nothing is known yet': { events: [], look: 5_000 },
  'a picture came from the phone': { events: start(), look: 2_000 },
  'a tap is on its way': { events: [...start(), tap(2_000)], look: 2_100 },
  'the hub took it': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'receipt', receipt: { id: 'a1', phase: 'accepted' }, at: 2_300 },
    ],
    look: 2_400,
  },
  'the lamp says so itself': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'receipt', receipt: { id: 'a1', phase: 'accepted' }, at: 2_300 },
      { type: 'glance', glance: glance(2, [lit, door, evening, heater]), at: 2_900 },
    ],
    look: 3_000,
  },
  'the news is shown for a while': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'receipt', receipt: { id: 'a1', phase: 'confirmed' }, at: 2_300 },
      { type: 'tick', at: 6_299 },
    ],
    look: 6_299,
  },
  'and then it goes': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'receipt', receipt: { id: 'a1', phase: 'confirmed' }, at: 2_300 },
      { type: 'tick', at: 6_300 },
    ],
    look: 6_300,
  },
  'a second tap before the answer is the same tap': {
    events: [...start(), tap(2_000), tap(2_200, 'light.desk', 'a2')],
    look: 2_300,
  },
  'a turn that goes on ends where the crown stops': {
    events: [
      ...start(),
      { type: 'order', id: 'a1', tile: 'light.desk', value: 40, at: 2_000 },
      { type: 'order', id: 'a2', tile: 'light.desk', value: 63, at: 2_500 },
      { type: 'receipt', receipt: { id: 'a1', phase: 'accepted' }, at: 2_600 },
    ],
    look: 2_700,
  },
  'a lamp that rounds has done it': {
    events: [
      ...start(),
      { type: 'order', id: 'a1', tile: 'light.desk', value: 60, at: 2_000 },
      { type: 'glance', glance: glance(2, [lit, door, evening, heater]), at: 2_600 },
    ],
    look: 2_700,
  },
  'the phone goes away before the answer': {
    events: [...start(), tap(2_000), { type: 'route', route: 'none', at: 2_100 }],
    look: 4_000,
  },
  'and nobody can tell what became of it': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'route', route: 'none', at: 2_100 },
      { type: 'tick', at: 12_000 },
    ],
    look: 12_500,
  },
  'the phone is back and says what became of it': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'route', route: 'none', at: 2_100 },
      near(5_000),
      { type: 'receipt', receipt: { id: 'a1', phase: 'confirmed' }, at: 5_100 },
    ],
    look: 5_200,
  },
  'an answer after the end changes nothing': {
    events: [
      ...start(),
      tap(2_000),
      { type: 'tick', at: 12_000 },
      { type: 'receipt', receipt: { id: 'a1', phase: 'confirmed' }, at: 12_100 },
    ],
    look: 12_200,
  },
  'nothing waits for a better moment': {
    events: [...start(), { type: 'route', route: 'none', at: 1_500 }, tap(2_000)],
    look: 2_100,
  },
  'a door asks first': { events: [...start(), tap(2_000, 'lock.front')], look: 2_100 },
  'and opens after a yes': {
    events: [...start(), { type: 'order', id: 'a1', tile: 'lock.front', asked: true, at: 2_000 }],
    look: 2_100,
  },
  'a guest only looks': {
    events: [
      near(1_000),
      { type: 'glance', glance: glance(1, undefined, { control: false }), at: 1_000 },
      tap(2_000),
    ],
    look: 2_100,
  },
  'a device that cannot be reached offers nothing': {
    events: [...start(), tap(2_000, 'climate.hall')],
    look: 2_100,
  },
  'an older picture is not shown over a newer one': {
    events: [
      near(1_000),
      { type: 'glance', glance: glance(5, [lit]), at: 1_000 },
      { type: 'glance', glance: glance(4), at: 1_100 },
    ],
    look: 1_200,
  },
  'a phone that started anew counts from one': {
    events: [
      near(1_000),
      { type: 'glance', glance: glance(5, [lit]), at: 1_000 },
      { type: 'glance', glance: glance(1, undefined, { source: 'phone-2' }), at: 1_100 },
    ],
    look: 1_200,
  },
  'another home knows nothing of what was asked here': {
    events: [
      ...start(),
      tap(2_000),
      {
        type: 'glance',
        glance: glance(1, [lamp], { source: 'hub-7', home: 'q0', name: 'Дача' }),
        at: 2_100,
      },
    ],
    look: 2_200,
  },
  'a picture gets old': { events: start(), look: 1_000 + 7 * 60_000 },
  'a phone that lost the hub says what it remembers': {
    events: [
      near(1_000),
      { type: 'glance', glance: glance(1, undefined, { live: false }), at: 1_000 },
    ],
    look: 1_100,
  },
  'nothing stays after signing out': {
    events: [...start(), tap(2_000), { type: 'gone', at: 2_500 }],
    look: 2_600,
  },
  'a message of another time is left alone': {
    events: [...start(), { type: 'glance', glance: glance(2, [lit], { schema: 2 }), at: 2_000 }],
    look: 2_100,
  },
};

const DIALS: readonly (readonly [dial: Omit<WristDial, 'act' | 'label'>, clicks: number])[] = [
  [{ value: 0, min: 0, max: 100, step: 10, unit: '%' }, 3],
  [{ value: 59, min: 0, max: 100, step: 10, unit: '%' }, 0],
  [{ value: 59, min: 0, max: 100, step: 10, unit: '%' }, 1],
  [{ value: 95, min: 0, max: 100, step: 10, unit: '%' }, 9],
  [{ value: 5, min: 0, max: 100, step: 10, unit: '%' }, 0],
  [{ value: 21.5, min: 7, max: 35, step: 0.5, unit: '°' }, -1],
  [{ value: 21.3, min: 7, max: 35, step: 0.1, unit: '°' }, 2],
  [{ value: -2.5, min: -20, max: 5, step: 5, unit: '°' }, 0],
  [{ value: 2_700, min: 2_202, max: 6_535, step: 250, unit: 'K' }, -4],
];

export function wristVectors() {
  return {
    about: 'Written by packages/core/test/wrist/vectors.test.ts with WRITE_VECTORS=1. Not by hand.',
    schema: WRIST_SCHEMA,
    scenarios: Object.entries(SCENARIOS).map(([name, { events, look }]) => {
      const state = events.reduce(reduceWrist, EMPTY_WRIST);
      return { name, events, look, state, ask: unanswered(state), view: viewWrist(state, look) };
    }),
    dials: DIALS.map(([shape, clicks]) => {
      const dial: WristDial = { act: 'turn', label: 'Turn', ...shape };
      return { dial, clicks, value: turnDial(dial, clicks) };
    }),
  };
}
