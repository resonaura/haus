/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HausAction, Snapshot } from '@haus/ha/types';
import type { OptimisticHomeBridge } from '@haus/ha/ui/optimistic-bridge';
import { CommandLedger, failedPhase } from './ledger.js';
import { runNotice, runsIn } from './runs.js';

export interface HomeOrdersPorts {
  readonly optimistic: () => Pick<OptimisticHomeBridge, 'executeBatch' | 'project'>;
  readonly request: (message: Record<string, unknown>) => Promise<unknown>;
  readonly snapshot: () => Snapshot | null;
  /** Something that the person has to know although the command went through. */
  readonly notice: (text: string) => void;
}

/** What is asked of a home and how each command ended, the same for every client. */
export class HomeOrders {
  readonly commands = new CommandLedger();

  constructor(private readonly ports: HomeOrdersPorts) {}

  /** One request for everything that waited for the device. */
  send = async (action: HausAction): Promise<unknown> => {
    const ids = this.commands.send(action.target.entity_id);
    try {
      const answer = await this.ports.request({ type: 'call_service', ...action });
      const runs = runsIn(answer);
      for (const id of ids) this.commands.move(id, 'accepted', { runs });
      const snapshot = this.ports.snapshot();
      const notice = snapshot && runNotice(runs, snapshot);
      if (notice) this.ports.notice(notice);
      return answer;
    } catch (error) {
      for (const id of ids) this.commands.move(id, failedPhase(error));
      throw error;
    }
  };

  /** `commands` follows them under these numbers. `done` fails with the first that failed. */
  start(actions: readonly HausAction[]): {
    readonly ids: readonly number[];
    readonly done: Promise<void>;
  } {
    const ids = actions.map((action) => this.commands.open(action));
    const run = async () => {
      try {
        await this.ports.optimistic().executeBatch(actions);
      } catch (error) {
        // After a failure the rest of a group is not sent.
        for (const id of ids) this.commands.cancel(id);
        throw error;
      }
    };
    return { ids, done: run() };
  }

  /** The devices reported, or did not in time. */
  settle(phase: 'confirmed' | 'timed-out'): void {
    this.commands.observe(new Set(this.ports.optimistic().project()?.pendingEntityIds), phase);
  }
}
