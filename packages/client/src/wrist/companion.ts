/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * The home that is open on this phone, for the watches that belong to it. They get a small picture
 * and never the session of the phone. What they ask for goes the way of a tap on the phone, with
 * the rights that this person has now.
 */

import {
  WristSource,
  type WristAnswer,
  type WristGlance,
  type WristOrder,
  type WristPhase,
} from '@haus/core/wrist';
import { wristCommand, wristGlance, type WristHome } from '@haus/ha/view/home/wrist';
import type { HomeController } from '../session/controller.js';
import type { CommandPhase } from '@haus/host/home/ledger';

/** How the phone reaches its watches: WatchConnectivity or the Data Layer. */
export interface WristLink {
  /** Leaves the newest picture for the watches, or nothing where there is no home any more. */
  push(glance: WristGlance | undefined): void;
  onRequest(answer: (request: unknown, delayed: number) => Promise<WristAnswer>): () => void;
}

export interface WristOpenHome {
  readonly home: HomeController;
  readonly name: () => string;
  /** A name for the home that says nothing about it. */
  readonly mark: string;
  /** Reads the home if it may have changed unseen. A phone in a pocket hears nothing by itself. */
  readonly refresh?: () => Promise<void>;
}

/** The watch waits ten seconds. An order that comes this late is not carried out. */
const REFRESH_MS = 4_000;

/** A sensor that reports each second is not worth a radio message each second. */
const PUSH_MS = 2_000;

/** What the parts of an order became, as one. The worst is what a person has to know. */
export function wristPhase(phases: readonly CommandPhase[]): WristPhase {
  if (phases.some((phase) => phase === 'uncertain' || phase === 'timed-out')) return 'uncertain';
  if (!phases.length || phases.some((phase) => phase === 'rejected' || phase === 'cancelled'))
    return 'refused';
  return phases.every((phase) => phase === 'confirmed') ? 'confirmed' : 'accepted';
}

export class WristCompanion {
  private source?: WristSource;
  private open?: WristOpenHome;
  private stop?: () => void;
  private timer?: ReturnType<typeof setTimeout>;
  private pushed?: WristGlance;
  private pushedAt = 0;
  /** The watches know that there is no home. What they had from before is unknown at the start. */
  private empty = false;
  private readonly unlisten: () => void;

  constructor(
    private readonly link: WristLink,
    private readonly newId: () => string,
    private readonly now: () => number = Date.now,
  ) {
    this.unlisten = link.onRequest((request, delayed) => this.answer(request, delayed));
  }

  /** The home that is open now. Without one the watches forget the last. */
  setHome(open: WristOpenHome | undefined): void {
    if (open ? open.home === this.open?.home : this.empty) return;
    this.empty = !open;
    this.stop?.();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.open = open;
    this.pushed = undefined;
    if (!open) {
      this.source = undefined;
      this.link.push(undefined);
      return;
    }
    this.source = new WristSource({
      id: this.newId(),
      picture: () => {
        const home = this.read();
        return home && wristGlance(home);
      },
      carryOut: (order) => this.carryOut(order),
    });
    this.stop = open.home.subscribe(() => this.changed());
    this.changed();
  }

  dispose(): void {
    this.stop?.();
    clearTimeout(this.timer);
    this.unlisten();
    this.source = undefined;
    this.open = undefined;
  }

  private read(): WristHome | undefined {
    const { open } = this;
    const snapshot = open?.home.reported;
    if (!open || !snapshot) return undefined;
    const { preferences, rights } = open.home.getSnapshot();
    return {
      snapshot,
      preferences,
      home: open.mark,
      name: open.name(),
      control: rights.control,
      live: open.home.connected,
    };
  }

  private async answer(request: unknown, delayed: number): Promise<WristAnswer> {
    const started = this.now();
    await this.freshen();
    return this.source
      ? this.source.answer(request, delayed + this.now() - started)
      : { gone: true };
  }

  private async freshen(): Promise<void> {
    const reading = this.open?.refresh?.();
    if (!reading) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, REFRESH_MS);
    });
    await Promise.race([reading.catch(() => undefined), enough]);
    clearTimeout(timer);
  }

  private async carryOut(order: WristOrder): Promise<WristPhase> {
    const { open } = this;
    const home = this.read();
    const command = home && wristCommand(home, order);
    const started =
      open && command && open.home.order(command.target, command.intent, command.value);
    if (!open || !started) return 'refused';
    return wristPhase(await open.home.commands.answered(started.ids));
  }

  private changed(): void {
    if (this.timer) return;
    const wait = Math.max(0, this.pushedAt + PUSH_MS - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const glance = this.source?.glance();
      if (!glance || glance === this.pushed) return;
      this.pushed = glance;
      this.pushedAt = this.now();
      this.link.push(glance);
    }, wait);
  }
}
