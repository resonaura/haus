/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The home that is open on this phone, as widgets, shortcuts and notifications show it. The phone
 * hears nothing while the app is not on the screen, so the system wakes it now and then and it
 * looks once. A home that somebody has to be warned about in time needs a siren of its own.
 */

import type { WristPicture } from '@haus/core/wrist';
import { wristGlance } from '@haus/ha/view/home/wrist';
import type { HomeController } from '../session/controller.js';
import type { SurfaceDevice, SurfacePort, SurfaceState } from './contract.js';
import { surfaceNews, surfaceNotes, surfaceShortcuts } from './news.js';

export interface SurfaceHome {
  readonly home: HomeController;
  readonly name: () => string;
  /** A name for the home that says nothing about it. */
  readonly mark: string;
  /** Reads the home if it may have changed unseen. */
  readonly refresh?: () => Promise<void>;
  /** What this phone remembers about notifications of this home. It goes with the home. */
  readonly memory: {
    read(): Promise<string | undefined>;
    write(value: string): Promise<void>;
  };
}

interface Memory {
  readonly on: boolean;
  /** Alerts that the person has seen or was told of, while they last. */
  readonly told: readonly string[];
}

const NOTHING: Memory = { on: false, told: [] };
/** The system draws a widget a few dozen times a day, so not every report is worth one. */
const SHOW_MS = 5_000;
/** Without a change the age on a widget is still brought up to date this often. */
const AGE_MS = 15 * 60_000;

function parseMemory(value: string | undefined): Memory {
  try {
    const { on, told } = JSON.parse(value ?? '{}') as { on?: unknown; told?: unknown };
    return {
      on: on === true,
      told: Array.isArray(told) ? told.filter((id): id is string => typeof id === 'string') : [],
    };
  } catch {
    return NOTHING;
  }
}

export class PhoneSurface implements SurfacePort {
  private state: SurfaceState;
  private open?: SurfaceHome;
  private memory: Promise<Memory> = Promise.resolve(NOTHING);
  private stop?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private shown = '';
  private shownAt = 0;
  private active = true;
  /** One look after the other: two at once would tell the same thing twice. */
  private work: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly device: SurfaceDevice,
    private readonly now: () => number = Date.now,
  ) {
    this.state = { notes: device.notes ? 'off' : 'impossible' };
  }

  getSnapshot = (): SurfaceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** The home that is open now. Without one nothing of the last stays outside of the app. */
  setHome(open: SurfaceHome | undefined): void {
    if (open && open.home === this.open?.home) return;
    this.release();
    const before = this.memory;
    this.memory = open
      ? open.memory.read().then(parseMemory, () => NOTHING)
      : Promise.resolve(NOTHING);
    this.queue(async () => {
      const { told } = await before;
      if (told.length) await this.device.notes?.take(told);
      await this.settle();
    });
    this.open = open;
    if (!open) {
      this.device.show(undefined);
      this.device.shortcuts([]);
      return;
    }
    this.stop = open.home.subscribe(() => this.changed());
    this.changed();
  }

  /** The app came to the screen or left it. What is on the screen needs no notification. */
  setActive(active: boolean): void {
    if (active === this.active) return;
    // The person may have been in the settings of the phone.
    if (active) this.queue(() => this.settle());
    // The last thing that was seen is what the widgets go on with.
    else this.draw(true);
    this.active = active;
  }

  /** The system woke the app. Looks at the home once, draws it and tells what is new. */
  async look(): Promise<void> {
    const { open } = this;
    if (!open) return;
    await open.refresh?.();
    // A hub that answers with an error was reached, but nothing new is known.
    if (this.open !== open || !open.home.connected || open.home.getSnapshot().error) return;
    this.draw(true);
    this.queue(() => this.tell(open));
    await this.work;
  }

  async setNotes(on: boolean): Promise<void> {
    const { notes } = this.device;
    const { open } = this;
    if (!notes || !open) return;
    if (on) await notes.ask();
    this.queue(async () => {
      if (this.open !== open) return;
      const { told } = await this.memory;
      if (!on && told.length) await notes.take(told);
      // What is on the screen now was seen by the person who presses the switch.
      const seen = on ? this.alerts(open).map(({ id }) => id) : [];
      await this.remember(open, { on, told: seen });
      await this.settle();
    });
    await this.work;
  }

  dispose(): void {
    this.release();
    this.open = undefined;
    this.listeners.clear();
  }

  private release(): void {
    this.stop?.();
    this.stop = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.shown = '';
    this.shownAt = 0;
  }

  private queue(work: () => Promise<void>): void {
    this.work = this.work.then(work).catch(() => undefined);
  }

  private picture(open: SurfaceHome): WristPicture | undefined {
    const snapshot = open.home.reported;
    if (!snapshot) return undefined;
    const { preferences, rights } = open.home.getSnapshot();
    return wristGlance({
      snapshot,
      preferences,
      home: open.mark,
      name: open.name(),
      control: rights.control,
      live: open.home.connected,
    });
  }

  private alerts(open: SurfaceHome) {
    const picture = this.picture(open);
    return picture ? surfaceNotes(picture) : [];
  }

  private changed(): void {
    if (this.timer) return;
    const wait = Math.max(0, this.shownAt + SHOW_MS - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const { open } = this;
      // While nobody looks nothing is heard, so a change is not one of the home. `look` asks it.
      if (!open || !this.active) return;
      this.draw(false);
      this.queue(() => this.see(open));
    }, wait);
  }

  /** `age`: also when only the time on the widgets would be new. */
  private draw(age: boolean): void {
    const { open } = this;
    // What was only remembered is as old as it was. A widget has it already, with its age.
    if (!open?.home.connected) return;
    const picture = this.picture(open);
    if (!picture) return;
    const at = this.now();
    const news = surfaceNews(picture, at);
    const made = JSON.stringify({ ...news, at: 0 });
    if (made !== this.shown) this.device.shortcuts(surfaceShortcuts(picture));
    else if (at - this.shownAt < (age ? SHOW_MS : AGE_MS)) return;
    this.shown = made;
    this.shownAt = at;
    this.device.show(news);
  }

  /** The person looks at the app and sees what there is. */
  private async see(open: SurfaceHome): Promise<void> {
    const memory = await this.memory;
    if (!memory.on || this.open !== open || !open.home.connected) return;
    const now = this.alerts(open).map(({ id }) => id);
    const known = new Set(memory.told);
    if (now.length === known.size && now.every((id) => known.has(id))) return;
    if (memory.told.length) await this.device.notes?.take(memory.told);
    await this.remember(open, { ...memory, told: now });
  }

  private async tell(open: SurfaceHome): Promise<void> {
    const { notes } = this.device;
    const memory = await this.memory;
    if (!notes || !memory.on || this.open !== open || this.active) return;
    const now = this.alerts(open);
    const over = memory.told.filter((id) => !now.some((note) => note.id === id));
    if (over.length) await notes.take(over);
    const told = memory.told.filter((id) => !over.includes(id));
    if (await notes.allowed())
      for (const note of now) {
        if (told.includes(note.id)) continue;
        await notes.tell({ ...note, title: `${open.name()}: ${note.title}` });
        told.push(note.id);
      }
    await this.remember(open, { ...memory, told });
  }

  private async remember(open: SurfaceHome, memory: Memory): Promise<void> {
    this.memory = Promise.resolve(memory);
    await open.memory.write(JSON.stringify(memory));
  }

  /** Brings the switch and the system to what the person wants for this home. */
  private async settle(): Promise<void> {
    const { notes } = this.device;
    if (!notes) return;
    const { open } = this;
    const { on } = await this.memory;
    const allowed = on && (await notes.allowed());
    await notes.wake(allowed);
    if (this.open !== open) return;
    const next = !on ? 'off' : allowed ? 'on' : 'blocked';
    if (next === this.state.notes) return;
    this.state = { notes: next };
    for (const listener of this.listeners) listener();
  }
}
