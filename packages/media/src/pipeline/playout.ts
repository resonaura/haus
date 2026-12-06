/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { setTimeout as delay } from 'node:timers/promises';

/** Schedule decoded timestamps, never transport arrival bursts. Audio can join or leave this clock. */
export class VideoPlayoutClock {
  private anchor?: { media: number; wall: number };
  private previous?: number;
  private presentedAt?: number;
  private interval = 1 / 30;
  private audioJoined = false;
  private audioOffset = 0;
  private overdueStartedAt?: number;
  private lastOverdueWall?: number;

  constructor(
    private readonly audioTime: () => number | undefined,
    private readonly signal: AbortSignal,
    private readonly options: { readonly live?: boolean } = {},
  ) {}

  private time(media: number, wall: number): number {
    const audio = this.audioTime();
    if (audio !== undefined && Number.isFinite(audio)) {
      const elapsed = this.anchor ? Math.max(0, (wall - this.anchor.wall) / 1000) : 0;
      const predicted = this.anchor ? this.anchor.media + elapsed : audio + this.audioOffset;
      const phase = audio + this.audioOffset - predicted;
      // IPC telemetry can arrive late even while the audio callback keeps perfect time.
      // Follow small clock corrections gradually; real discontinuities still catch up immediately.
      const next =
        !this.audioJoined || Math.abs(phase) > 0.1
          ? audio + this.audioOffset
          : predicted + Math.max(-elapsed * 0.03, Math.min(elapsed * 0.03, phase));
      this.audioJoined = true;
      this.anchor = { media: next, wall };
      return next;
    }
    this.anchor ??= { media, wall };
    return this.anchor.media + (wall - this.anchor.wall) / 1000;
  }

  async wait(media: number): Promise<boolean> {
    this.signal.throwIfAborted();
    if (!Number.isFinite(media)) throw new Error('Invalid video presentation timestamp.');
    if (this.previous !== undefined) {
      const delta = media - this.previous;
      if (delta < -0.5) throw new Error('Video presentation timestamps moved backwards.');
      if (delta >= 1 / 120 && delta <= 1) this.interval = delta;
    }
    this.previous = media;
    for (;;) {
      this.signal.throwIfAborted();
      const wall = performance.now();
      let ahead = media - this.time(media, wall);
      if (this.presentedAt !== undefined) {
        // Discard expired pictures instead of replaying a stalled queue in a catch-up burst.
        if (ahead < -Math.min(0.05, this.interval * 0.75)) {
          if (this.options.live === false && !this.audioJoined) {
            // A silent file has no external clock to catch up with. Resume its cadence after a stall.
            this.anchor = { media, wall };
            ahead = 0;
          } else {
            // If frames continue arriving in real time past a brief burst, re-anchor to absorb
            // live camera clock skew or post-stall offset instead of dropping all future frames.
            const sustained =
              this.overdueStartedAt !== undefined &&
              wall - this.overdueStartedAt >= 150 &&
              this.lastOverdueWall !== undefined &&
              wall - this.lastOverdueWall >= 15;
            if (sustained && this.options.live !== false) {
              this.overdueStartedAt = undefined;
              this.lastOverdueWall = undefined;
              if (this.audioJoined) this.audioOffset += ahead;
              else this.anchor = { media, wall };
              ahead = 0;
            } else {
              this.overdueStartedAt ??= wall;
              this.lastOverdueWall = wall;
              return false;
            }
          }
        }
        if (ahead <= 0 && wall - this.presentedAt < Math.min(20, this.interval * 450)) return false;
      }
      if (ahead <= 0.001) {
        this.overdueStartedAt = undefined;
        this.lastOverdueWall = undefined;
        this.presentedAt = wall;
        return true;
      }
      await delay(Math.min(20, Math.max(1, ahead * 1000)), undefined, { signal: this.signal });
    }
  }
}
