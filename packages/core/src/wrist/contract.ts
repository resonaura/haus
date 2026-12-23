/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What a watch and the thing that serves it say to each other. That is a phone nearby, or a hub
 * that the watch is signed in to itself. A watch gets a glance: a small picture of the home with
 * what a tap and a turn do, already made of capabilities and rights. It answers with orders. It
 * knows nothing about entities, services or integrations, and the watches of both systems read
 * the same messages.
 */

import { isRecord } from '../record.js';

export const WRIST_SCHEMA = 1;

export const WRIST_LIMITS = {
  /** A glance as JSON. The two systems let 64 and 100 KB through at one time. */
  glanceBytes: 48 * 1024,
  tiles: 64,
  scenes: 16,
  alerts: 5,
  /** An order that comes later than this is not carried out. Nobody expects it any more. */
  orderMs: 10_000,
  /** Without news for this long a watch says how old its picture is. */
  freshMs: 90_000,
  /** How many finished orders are remembered, so that none is carried out twice. */
  receipts: 64,
} as const;

export const WRIST_ICONS = [
  'light',
  'plug',
  'climate',
  'cover',
  'lock',
  'fan',
  'media',
  'sensor',
  'scene',
  'other',
] as const;
export type WristIcon = (typeof WRIST_ICONS)[number];

/** What a tap does. `want` is how things are afterwards, so doing it twice does it once. */
export interface WristPress {
  readonly act: string;
  readonly label: string;
  readonly want?: 'on' | 'off';
  /** Lets somebody in or lets something out. The watch asks before it sends this. */
  readonly ask?: true;
}

/** What a turn of the crown or the bezel does. */
export interface WristDial {
  readonly act: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: '%' | 'K' | '°';
}

export interface WristTile {
  readonly id: string;
  readonly name: string;
  /** Where it is. The name leaves this out, so a list over several rooms has to say it. */
  readonly room?: string;
  readonly icon: WristIcon;
  /** How it is now, in as few words as fit. */
  readonly text: string;
  readonly on: boolean;
  /** The hub reaches the device. */
  readonly live: boolean;
  readonly press?: WristPress;
  readonly dial?: WristDial;
}

export interface WristRoom {
  readonly id: string;
  readonly name: string;
  readonly tiles: readonly string[];
}

export interface WristAlert {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  /** Somebody may be in danger: smoke, gas or water. Older watches skip this. */
  readonly critical?: true;
}

export interface WristGlance {
  readonly schema: number;
  /** Who made it, new each time that one starts. Its glances are numbered. */
  readonly source: string;
  readonly number: number;
  /** A name for the home that says nothing about it. */
  readonly home: string;
  readonly name: string;
  /** False where the person may only look. */
  readonly control: boolean;
  /** The source itself hears the hub. If not, this is what it remembers. */
  readonly live: boolean;
  readonly tiles: readonly WristTile[];
  readonly favorites: readonly string[];
  readonly scenes: readonly string[];
  readonly rooms: readonly WristRoom[];
  readonly alerts: readonly WristAlert[];
  /** How many lights are on, for a complication. It names no device and no room. */
  readonly lightsOn: number;
}

export interface WristOrder {
  readonly schema: number;
  /** Made up by the watch, once for each tap. */
  readonly id: string;
  readonly home: string;
  readonly tile: string;
  readonly act: string;
  readonly want?: 'on' | 'off';
  readonly value?: number;
  /** The person said yes on the watch. */
  readonly asked?: true;
  /** How long the watch still waits, in milliseconds. Clocks differ, so it is not a time. */
  readonly waits: number;
}

export type WristPhase =
  /** The hub took it. */
  | 'accepted'
  /** The device says that it is so. */
  | 'confirmed'
  | 'refused'
  /** Nobody can tell. It is never sent again by itself. */
  | 'uncertain';

export const WRIST_REASONS = [
  'look_only',
  'other_home',
  'changed',
  'offline',
  'late',
  'ask_first',
  'unknown',
  'failed',
] as const;
export type WristReason = (typeof WRIST_REASONS)[number];

export interface WristReceipt {
  readonly id: string;
  readonly phase: WristPhase;
  readonly reason?: WristReason;
}

const text = (value: unknown, most: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= most;

/** Reads an order that came over the air. What is not one gives nothing. */
export function parseWristOrder(input: unknown): WristOrder | undefined {
  if (!isRecord(input)) return undefined;
  const { schema, id, home, tile, act, want, value, asked, waits } = input;
  if (schema !== WRIST_SCHEMA || !text(id, 64) || !text(home, 64)) return undefined;
  if (!text(tile, 255) || !text(act, 32)) return undefined;
  if (typeof waits !== 'number' || !(waits > 0) || waits > WRIST_LIMITS.orderMs) return undefined;
  if (want !== undefined && want !== 'on' && want !== 'off') return undefined;
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value)))
    return undefined;
  return {
    schema,
    id,
    home,
    tile,
    act,
    waits,
    ...(want === undefined ? {} : { want }),
    ...(value === undefined ? {} : { value }),
    ...(asked === true ? { asked } : {}),
  };
}

/** What a watch says to a phone nearby. To a hub it says the same with paths. */
export type WristRequest =
  | { readonly ask: 'glance' }
  | { readonly ask: 'order'; readonly order: unknown }
  /** What became of an order that got no answer. */
  | { readonly ask: 'about'; readonly id: string };

export interface WristAnswer {
  /** The app on the phone does not run, and the system does not start it for this. */
  readonly asleep?: true;
  /** There is no home here now, or this person may no longer see it. */
  readonly gone?: true;
  readonly glance?: WristGlance;
  readonly receipt?: WristReceipt;
}

export function parseWristRequest(input: unknown): WristRequest | undefined {
  if (!isRecord(input)) return undefined;
  if (input.ask === 'glance') return { ask: 'glance' };
  if (input.ask === 'order') return { ask: 'order', order: input.order };
  return input.ask === 'about' && text(input.id, 64) ? { ask: 'about', id: input.id } : undefined;
}

/** What a phone knows about the watch that belongs to it. */
export interface WristWatch {
  /** Stays the same for this watch, and names nobody. */
  readonly id: string;
  readonly name: string;
  /** Haus is on the watch as well. */
  readonly app: boolean;
}

export interface WristPortState {
  readonly watch?: WristWatch;
  /** Whether the watch may reach the hub without the phone. A hub in firmware has no way for it. */
  readonly alone: 'no' | 'yes' | 'impossible';
}

/** The watch in the settings of the phone. */
export interface WristPort {
  readonly getSnapshot: () => WristPortState;
  readonly subscribe: (listener: () => void) => () => void;
  /** `code` when the people who run the home have to let the watch in; call again with theirs. */
  invite(code?: string): Promise<'done' | 'code'>;
}
