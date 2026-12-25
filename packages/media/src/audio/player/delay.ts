/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** How long sound has to be late all the time before it is played later. */
const SUSTAINED_MS = 500;
/** A source that catches up arrives faster than it plays, and is given time to do so. */
const CATCHING_UP = 0.1;
/** Room for packets that do not arrive evenly. */
const ROOM = 0.04;

/**
 * How much later than its own time live sound is played. The time of an output goes on while a
 * source stands still. If the source stays behind after that, all its sound is late, and would be
 * dropped for as long as it plays. Pictures move their time in `VideoPlayoutClock` likewise.
 */
export class LiveDelay {
  private late?: { readonly since: number; readonly first: number; most: number };
  private delay = 0;

  /** In seconds. */
  get value(): number {
    return this.delay;
  }

  /** Takes the lateness of each packet in seconds. A packet that is early has a negative one. */
  observe(lateness: number, at: number): void {
    if (lateness <= 0) {
      this.late = undefined;
      return;
    }
    this.late ??= { since: at, first: lateness, most: lateness };
    this.late.most = Math.max(this.late.most, lateness);
    if (at - this.late.since < SUSTAINED_MS) return;
    if (this.late.first - lateness < CATCHING_UP) this.delay += this.late.most + ROOM;
    this.late = undefined;
  }
}
