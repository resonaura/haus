/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What a watch knows and shows. The apps for the wrist are written in Swift and Kotlin, because
 * neither system runs a script. This is what they have to do: `vectors.json` is made of it and
 * both are tested with it.
 *
 * Times are those of the watch, in milliseconds.
 */

import {
  WRIST_LIMITS,
  WRIST_SCHEMA,
  type WristDial,
  type WristGlance,
  type WristOrder,
  type WristPhase,
  type WristReason,
  type WristReceipt,
  type WristTile,
} from './contract.js';

/** How the home is reached now: through the phone, from the watch itself, or not. */
export type WristRoute = 'phone' | 'hub' | 'none';

export interface WristPending {
  readonly order: WristOrder;
  /** `sent` has left the watch and nobody has answered. */
  readonly phase: 'sent' | WristPhase;
  readonly reason?: WristReason;
  readonly at: number;
}

export interface WristState {
  readonly route: WristRoute;
  readonly glance?: WristGlance;
  /** When the glance came. */
  readonly heard: number;
  readonly orders: readonly WristPending[];
}

export const EMPTY_WRIST: WristState = { route: 'none', heard: 0, orders: [] };

export type WristEvent =
  | { readonly type: 'route'; readonly route: WristRoute; readonly at: number }
  | { readonly type: 'glance'; readonly glance: WristGlance; readonly at: number }
  /** The person signed out or was removed. Nothing about the home stays on the wrist. */
  | { readonly type: 'gone'; readonly at: number }
  | {
      readonly type: 'order';
      readonly id: string;
      readonly tile: string;
      /** A turn of the crown ends in a value. Without one it is a tap. */
      readonly value?: number;
      readonly asked?: true;
      readonly at: number;
    }
  | { readonly type: 'receipt'; readonly receipt: WristReceipt; readonly at: number }
  | { readonly type: 'tick'; readonly at: number };

/** How long the end of an order is shown. */
const SHOWN_MS = 4_000;

const waiting = ({ phase }: WristPending): boolean => phase === 'sent' || phase === 'accepted';

const tileOf = ({ glance }: WristState, id: string): WristTile | undefined =>
  glance?.tiles.find((tile) => tile.id === id);

/** Whether the picture of the home already shows what the order was for. */
function shows(tile: WristTile | undefined, { want, value }: WristOrder): boolean {
  if (!tile?.live) return false;
  if (want !== undefined) return tile.on === (want === 'on');
  // Devices round: 60 % comes back as 59.
  const { dial } = tile;
  return value !== undefined && !!dial && Math.abs(dial.value - value) <= dial.step / 2;
}

const moved = (
  state: WristState,
  change: (pending: WristPending) => WristPending,
): readonly WristPending[] => {
  const orders = state.orders.map(change);
  return orders.every((order, index) => order === state.orders[index]) ? state.orders : orders;
};

/** The order for a tap or a turn, or why there is none. */
function newOrder(
  state: WristState,
  event: Extract<WristEvent, { type: 'order' }>,
): WristPending | undefined {
  const tile = tileOf(state, event.tile);
  const offer = event.value === undefined ? tile?.press : tile?.dial;
  if (!state.glance || !tile || !offer) return undefined;
  // A second tap before the first has an answer is the same tap, by a person who saw nothing move.
  // A turn that goes on is not: where the crown stops is what the person wants.
  if (
    event.value === undefined &&
    state.orders.some((pending) => waiting(pending) && pending.order.tile === event.tile)
  )
    return undefined;
  const { press, dial } = tile;
  const order: WristOrder = {
    schema: WRIST_SCHEMA,
    id: event.id,
    home: state.glance.home,
    tile: tile.id,
    act: offer.act,
    ...(event.value === undefined || !dial
      ? press?.want === undefined
        ? {}
        : { want: press.want }
      : { value: turnDial({ ...dial, value: event.value }, 0) }),
    ...(event.asked ? { asked: true as const } : {}),
    waits: WRIST_LIMITS.orderMs,
  };
  const refused = (reason: WristReason): WristPending => ({
    order,
    phase: 'refused',
    reason,
    at: event.at,
  });
  if (!state.glance.control) return refused('look_only');
  // Nothing waits on a watch for a better moment. A door must not open an hour later.
  if (state.route === 'none' || !tile.live) return refused('offline');
  if (event.value === undefined && press?.ask && !event.asked) return refused('ask_first');
  return { order, phase: 'sent', at: event.at };
}

export function reduceWrist(state: WristState, event: WristEvent): WristState {
  switch (event.type) {
    case 'route':
      return event.route === state.route ? state : { ...state, route: event.route };
    case 'glance': {
      const { glance: before } = state;
      const { glance, at } = event;
      if (glance.schema !== WRIST_SCHEMA) return state;
      if (before?.source === glance.source && glance.number < before.number) return state;
      const next = { ...state, glance, heard: at };
      return {
        ...next,
        // Another home knows nothing about what was asked of the last one.
        orders:
          before && before.home !== glance.home
            ? []
            : moved(next, (pending) =>
                waiting(pending) && shows(tileOf(next, pending.order.tile), pending.order)
                  ? { ...pending, phase: 'confirmed', at }
                  : pending,
              ),
      };
    }
    case 'gone':
      return { ...EMPTY_WRIST, route: state.route };
    case 'order': {
      const order = newOrder(state, event);
      return order
        ? {
            ...state,
            orders: [
              ...state.orders.filter((pending) => pending.order.tile !== order.order.tile),
              order,
            ],
          }
        : state;
    }
    case 'receipt': {
      const { id, phase, reason } = event.receipt;
      const orders = moved(state, (pending) =>
        pending.order.id === id && waiting(pending) && pending.phase !== phase
          ? {
              order: pending.order,
              phase,
              ...(reason === undefined ? {} : { reason }),
              at: event.at,
            }
          : pending,
      );
      return orders === state.orders ? state : { ...state, orders };
    }
    case 'tick': {
      const kept = state.orders.filter(
        (pending) => pending.phase === 'sent' || event.at - pending.at < SHOWN_MS,
      );
      const orders = moved({ ...state, orders: kept }, (pending) =>
        pending.phase === 'sent' && event.at - pending.at >= WRIST_LIMITS.orderMs
          ? { ...pending, phase: 'uncertain', at: event.at }
          : pending,
      );
      return orders.length === state.orders.length &&
        orders.every((order, index) => order === state.orders[index])
        ? state
        : { ...state, orders };
    }
  }
}

/** Orders that left and have no answer. After a break the watch asks about these, and only asks. */
export const unanswered = (state: WristState): readonly string[] =>
  state.orders.filter(({ phase }) => phase === 'sent').map(({ order }) => order.id);

/** Halves go up, also below zero. Swift and Kotlin round them each in their own way. */
const nearest = (value: number): number => Math.floor(value + 0.5);

/** The value after some clicks of the crown, on a step of the dial and within its ends. */
export function turnDial(dial: WristDial, clicks: number): number {
  const { min, max, step, value } = dial;
  const steps = nearest((value - min) / step) + clicks;
  const next = Math.min(max, Math.max(min, min + steps * step));
  return nearest(next * 100) / 100;
}

export type WristNote = 'sending' | 'sent' | 'done' | 'uncertain' | WristReason;

export interface WristTileView {
  readonly id: string;
  /** As it will be when the order that is on its way is carried out. */
  readonly on: boolean;
  readonly value?: number;
  readonly note?: WristNote;
  /** A tap or a turn does something now. */
  readonly ready: boolean;
}

export interface WristView {
  /** `old` says since when; `none` has nothing to show. */
  readonly age: 'now' | 'old' | 'none';
  readonly minutes: number;
  readonly tiles: readonly WristTileView[];
}

const NOTES: Readonly<Record<Exclude<WristPending['phase'], 'refused'>, WristNote>> = {
  sent: 'sending',
  accepted: 'sent',
  confirmed: 'done',
  uncertain: 'uncertain',
};

export function viewWrist(state: WristState, now: number): WristView {
  const { glance, route, heard } = state;
  if (!glance) return { age: 'none', minutes: 0, tiles: [] };
  const passed = Math.max(0, now - heard);
  const fresh = route !== 'none' && glance.live && passed <= WRIST_LIMITS.freshMs;
  return {
    age: fresh ? 'now' : 'old',
    minutes: Math.floor(passed / 60_000),
    tiles: glance.tiles.map((tile) => {
      const pending = state.orders.find(({ order }) => order.tile === tile.id);
      const expected = pending && waiting(pending) ? pending.order : undefined;
      const value = expected?.value ?? tile.dial?.value;
      return {
        id: tile.id,
        on: expected?.want === undefined ? tile.on : expected.want === 'on',
        ...(value === undefined ? {} : { value }),
        ...(pending
          ? {
              note:
                pending.phase === 'refused' ? (pending.reason ?? 'failed') : NOTES[pending.phase],
            }
          : {}),
        ready:
          glance.control &&
          route !== 'none' &&
          tile.live &&
          Boolean(tile.press || tile.dial) &&
          !expected,
      };
    }),
  };
}
