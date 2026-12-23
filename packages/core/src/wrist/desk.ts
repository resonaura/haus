/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Where orders from a watch come in, on the phone or on the hub. Each is carried out at most once.
 * The same order again, or a question about it after the connection was lost, gives what became of
 * the first one.
 */

import {
  parseWristOrder,
  WRIST_LIMITS,
  type WristGlance,
  type WristOrder,
  type WristPhase,
  type WristReceipt,
  type WristReason,
} from './contract.js';

export interface WristDeskPorts {
  /** The home as its devices report it, or nothing while it is not known. */
  readonly glance: () => WristGlance | undefined;
  /**
   * Gives an order to the home and says whether it was taken. What the devices do after that is
   * seen in the next glance.
   */
  readonly carryOut: (order: WristOrder) => Promise<WristPhase>;
}

/** Acts that lead to a state. If the home is there already, there is nothing to do. */
const LEADS_TO_STATE = new Set(['toggle', 'lock', 'unlock', 'open', 'close', 'play-pause']);

export class WristDesk {
  private readonly receipts = new Map<string, WristReceipt>();
  private readonly working = new Map<string, Promise<WristReceipt>>();

  constructor(private readonly ports: WristDeskPorts) {}

  /** Carries out an order, or says what became of it if it was here before. */
  async take(input: unknown, delayed = 0): Promise<WristReceipt | undefined> {
    const order = parseWristOrder(input);
    if (!order) return undefined;
    const before = this.working.get(order.id) ?? this.receipts.get(order.id);
    if (before) return before;
    const refusal = this.refusal(order, delayed);
    if (refusal === 'done') return this.keep({ id: order.id, phase: 'confirmed' });
    if (refusal) return this.keep({ id: order.id, phase: 'refused', reason: refusal });
    const answer = this.work(order);
    this.working.set(order.id, answer);
    try {
      return await answer;
    } finally {
      this.working.delete(order.id);
    }
  }

  /**
   * What became of an order. One that never came here is `unknown`: this desk did not act on it.
   * It may have started anew since, so the watch still does not send the order again.
   */
  async about(id: string): Promise<WristReceipt> {
    return (
      (await this.working.get(id)) ??
      this.receipts.get(id) ?? { id, phase: 'uncertain', reason: 'unknown' }
    );
  }

  private refusal(order: WristOrder, delayed: number): WristReason | 'done' | undefined {
    if (delayed >= order.waits) return 'late';
    const glance = this.ports.glance();
    if (!glance?.live) return 'offline';
    if (glance.home !== order.home) return 'other_home';
    if (!glance.control) return 'look_only';
    const tile = glance.tiles.find(({ id }) => id === order.tile);
    if (!tile) return 'changed';
    if (!tile.live) return 'offline';
    if (order.value !== undefined) {
      const { dial } = tile;
      const fits = dial && order.value >= dial.min && order.value <= dial.max;
      return dial?.act === order.act && fits ? undefined : 'changed';
    }
    // Somebody else was faster, and it is as the person wants it.
    if (order.want && LEADS_TO_STATE.has(order.act) && tile.on === (order.want === 'on'))
      return 'done';
    const { press } = tile;
    if (press?.act !== order.act || press.want !== order.want) return 'changed';
    return press.ask && !order.asked ? 'ask_first' : undefined;
  }

  private async work(order: WristOrder): Promise<WristReceipt> {
    const phase = await this.ports.carryOut(order).catch(() => 'uncertain' as const);
    return this.keep({
      id: order.id,
      phase,
      ...(phase === 'refused' ? { reason: 'failed' as const } : {}),
    });
  }

  private keep(receipt: WristReceipt): WristReceipt {
    this.receipts.set(receipt.id, receipt);
    for (const id of this.receipts.keys()) {
      if (this.receipts.size <= WRIST_LIMITS.receipts) break;
      this.receipts.delete(id);
    }
    return receipt;
  }
}
