/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { RunOutcome } from '@haus/core/automation';
import type { HausAction } from '@haus/ha/types';

/**
 * What is known about one command, from this device's side.
 *
 * `uncertain` is not a failure: the request left and no answer came, so the hub may have acted.
 * Such a command is never sent again by the app, because a second unlock, toggle or infrared code
 * is a second physical action.
 */
export type CommandPhase =
  | 'queued'
  | 'transmitted'
  | 'accepted'
  | 'confirmed'
  | 'rejected'
  | 'cancelled'
  | 'timed-out'
  | 'uncertain';

export interface CommandRecord {
  readonly id: number;
  readonly action: Pick<HausAction, 'domain' | 'service' | 'target'>;
  readonly phase: CommandPhase;
  readonly at: number;
  readonly status?: number;
  /** How the scene or the rule went, from a hub that says so. */
  readonly runs?: readonly RunOutcome[];
}

const FINAL = new Set<CommandPhase>([
  'confirmed',
  'rejected',
  'cancelled',
  'timed-out',
  'uncertain',
]);

/** Whether a device's own state shows that the command took effect. */
const hasOwnState = ({ domain }: CommandRecord['action']): boolean =>
  !['scene', 'script', 'automation', 'button', 'input_button', 'remote'].includes(domain);

export const isSettled = (phase: CommandPhase): boolean => FINAL.has(phase);

/** The answer, or the lack of one, that a failed request stands for. */
export function failedPhase(error: unknown): CommandPhase {
  const detail: Record<string, unknown> =
    typeof error === 'object' && error !== null ? { ...error } : {};
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : '';
  if (typeof detail.status === 'number') {
    if (detail.status === 408 || detail.status === 504) return 'timed-out';
    // The hub was reached and refused. Its own failures, 5xx, may come after a device moved.
    return detail.status >= 400 && detail.status < 500 ? 'rejected' : 'uncertain';
  }
  if (name === 'TimeoutError' || name === 'AbortError') return 'timed-out';
  if (
    /^(offline$|capability_|request_cancelled|session_changed|The home connection changed)/.test(
      message,
    )
  )
    return 'cancelled';
  return 'uncertain';
}

/** The last commands and how each one ended, newest last. */
export class CommandLedger {
  private records: readonly CommandRecord[] = [];
  private sequence = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly limit = 50,
    private readonly now: () => number = Date.now,
  ) {}

  getSnapshot = (): readonly CommandRecord[] => this.records;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  open(action: HausAction): number {
    const { domain, service, target } = action;
    const id = (this.sequence += 1);
    const record: CommandRecord = {
      id,
      action: { domain, service, target },
      phase: 'queued',
      at: this.now(),
    };
    this.publish([...this.records, record].slice(-this.limit));
    return id;
  }

  /** Moves a command on. One that already ended keeps its ending. */
  move(id: number, phase: CommandPhase, about: Pick<CommandRecord, 'runs' | 'status'> = {}): void {
    const record = this.records.find((item) => item.id === id);
    if (!record || isSettled(record.phase) || record.phase === phase) return;
    const next = { ...record, phase, at: this.now(), ...about };
    this.publish(this.records.map((item) => (item === record ? next : item)));
  }

  /** Withdraws a command that has not been sent. One that has is left to its answer. */
  cancel(id: number): void {
    if (this.records.some((record) => record.id === id && record.phase === 'queued'))
      this.move(id, 'cancelled');
  }

  /** Everything that waited for this device goes out as one request, the newest value winning. */
  send(entityId: string): readonly number[] {
    const ids = this.records
      .filter((record) => record.phase === 'queued' && record.action.target.entity_id === entityId)
      .map((record) => record.id);
    for (const id of ids) this.move(id, 'transmitted');
    return ids;
  }

  /**
   * Compares with what devices report. An accepted command whose device no longer waits is done.
   * Scenes and other commands without a state of their own stay `accepted`: nobody can tell.
   */
  observe(pending: ReadonlySet<string>, phase: 'confirmed' | 'timed-out'): void {
    for (const { id, action, phase: current } of this.records) {
      const { entity_id } = action.target;
      if (current !== 'accepted' || pending.has(entity_id) || !hasOwnState(action)) continue;
      this.move(id, phase);
    }
  }

  /** The home was left: what waited is not going to be sent, what left will not be heard of. */
  abandon(): void {
    this.publish(
      this.records.map((record) =>
        isSettled(record.phase)
          ? record
          : {
              ...record,
              phase: record.phase === 'queued' ? 'cancelled' : 'uncertain',
              at: this.now(),
            },
      ),
    );
  }

  /** The phases of some commands once each has an answer, or an end without one. */
  answered(ids: readonly number[]): Promise<readonly CommandPhase[]> {
    const phases = () =>
      ids.map((id) => this.records.find((record) => record.id === id)?.phase ?? 'uncertain');
    const open = (phase: CommandPhase) => phase === 'queued' || phase === 'transmitted';
    return new Promise((resolve) => {
      const look = () => {
        const now = phases();
        if (now.some(open)) return;
        this.listeners.delete(look);
        resolve(now);
      };
      this.listeners.add(look);
      look();
    });
  }

  private publish(records: readonly CommandRecord[]): void {
    this.records = records;
    for (const listener of this.listeners) listener();
  }
}
