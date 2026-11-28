/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/** A native click can authorize one feedback pulse only; unknown sources fail closed. */
export class TrackpadClickGate {
  private consumed = -Infinity;
  constructor(
    private readonly read: () => { time: number; trackpad: boolean } | undefined,
    private readonly now: () => number,
  ) {}
  claim() {
    const event = this.read();
    if (!event || !Number.isFinite(event.time) || event.time === this.consumed) return false;
    this.consumed = event.time;
    const age = this.now() - event.time;
    return event.trackpad && age >= 0 && age <= 200;
  }
}
