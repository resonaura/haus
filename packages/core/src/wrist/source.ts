/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  parseWristRequest,
  type WristAnswer,
  type WristGlance,
  type WristOrder,
  type WristPhase,
} from './contract.js';
import { WristDesk } from './desk.js';

export type WristPicture = Omit<WristGlance, 'source' | 'number'>;

export interface WristSourceOptions {
  /** A name of its own each time that it starts, so a watch does not mix up two counts. */
  readonly id: string;
  readonly picture: () => WristPicture | undefined;
  readonly carryOut: (order: WristOrder) => Promise<WristPhase>;
}

/** Serves watches with one home, on the phone or on the hub. */
export class WristSource {
  readonly desk: WristDesk;
  private last?: WristGlance;
  private made = '';

  constructor(private readonly options: WristSourceOptions) {
    this.desk = new WristDesk({
      glance: () => this.glance(),
      carryOut: options.carryOut,
    });
  }

  /** The home now. Its number goes up when something in it is different. */
  glance(): WristGlance | undefined {
    const picture = this.options.picture();
    if (!picture) return undefined;
    const made = JSON.stringify(picture);
    if (!this.last || made !== this.made) {
      this.made = made;
      this.last = { ...picture, source: this.options.id, number: (this.last?.number ?? 0) + 1 };
    }
    return this.last;
  }

  /** `delayed` is how long the question was on its way, where the transport can tell. */
  async answer(input: unknown, delayed = 0): Promise<WristAnswer> {
    const request = parseWristRequest(input);
    if (request?.ask === 'order') {
      const receipt = await this.desk.take(request.order, delayed);
      return receipt ? { receipt } : {};
    }
    if (request?.ask === 'about') return { receipt: await this.desk.about(request.id) };
    const glance = request && this.glance();
    return glance ? { glance } : request ? { gone: true } : {};
  }
}
