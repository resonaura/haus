/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * What a phone shows of the home outside of the app: widgets, the shortcuts of its icon and
 * notifications. All of them open a place in the app. None of them runs a command, and none of
 * them gets the address of the hub or anything that lets somebody in.
 */

import type { WristIcon } from '@haus/core/wrist';

export const SURFACE_SCHEMA = 1;

export const SURFACE_LIMITS = {
  tiles: 8,
  /** Android and iOS both show four at most. */
  shortcuts: 4,
  /** After this a widget says how old it is and does not say how many lights are on. */
  goodForMs: 60 * 60_000,
} as const;

export interface SurfaceTile {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly icon: WristIcon;
  readonly on: boolean;
  readonly live: boolean;
  /** Where a tap goes, such as `haus://room/kitchen`. */
  readonly link: string;
}

/** The picture for widgets. Those on a locked screen show only the two numbers of it. */
export interface SurfaceNews {
  readonly schema: number;
  readonly name: string;
  /** When the phone heard it, in milliseconds. */
  readonly at: number;
  readonly lightsOn: number;
  readonly alerts: number;
  readonly tiles: readonly SurfaceTile[];
}

export interface SurfaceShortcut {
  readonly id: string;
  readonly title: string;
  readonly icon: 'room' | 'scene';
  readonly link: string;
}

/** Smoke, gas or water. A weak battery is no reason to disturb somebody. */
export interface SurfaceNote {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly link: string;
}

/** The device under it. A build without a part of this leaves the part out. */
export interface SurfaceDevice {
  /** Draws the widgets again, or empties them where there is no home any more. */
  show(news: SurfaceNews | undefined): void;
  shortcuts(items: readonly SurfaceShortcut[]): void;
  readonly notes?: {
    /** Asks the person the first time, and says how they decided before after that. */
    ask(): Promise<boolean>;
    allowed(): Promise<boolean>;
    tell(note: SurfaceNote): Promise<void>;
    take(ids: readonly string[]): Promise<void>;
    /** Lets the system wake the app now and then, when it likes to. */
    wake(on: boolean): Promise<void>;
  };
}

export interface SurfaceState {
  /** `blocked`: the person wants them, and the settings of the phone do not let them through. */
  readonly notes: 'impossible' | 'off' | 'on' | 'blocked';
}

/** Notifications in the settings of the phone. */
export interface SurfacePort {
  readonly getSnapshot: () => SurfaceState;
  readonly subscribe: (listener: () => void) => () => void;
  setNotes(on: boolean): Promise<void>;
}
