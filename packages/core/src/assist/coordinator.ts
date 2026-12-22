/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ClientRole } from '../pairing/types.js';
import {
  ASSIST_LIMITS,
  ASSIST_SCHEMA,
  ASSIST_TASKS,
  unsuitable,
  type AssistGrant,
  type AssistHelperView,
  type AssistJob,
  type AssistOffer,
  type AssistOutcome,
  type AssistRecord,
  type AssistRefusal,
  type AssistTask,
} from './contract.js';

/** The signed-in client that a request came from. */
export interface AssistClient {
  readonly clientId: string;
  readonly name: string;
  readonly role: ClientRole;
  readonly homeId: string;
}

export interface AssistRequest<T> {
  readonly task: AssistTask;
  /** One piece of work with a key waits or runs at a time. A second request joins the first. */
  readonly key: string;
  readonly payload: unknown;
  /** All of it, from now. The hub never waits longer. */
  readonly timeoutMs: number;
  /** What the hub keeps of an output, or nothing when it does not take it. */
  readonly accept: (output: unknown, helper: AssistClient) => T | undefined;
  readonly count?: (accepted: T) => number;
}

export type AssistAnswer<T> =
  | { readonly outcome: 'done'; readonly value: T; readonly ms: number }
  | {
      readonly outcome: Exclude<AssistOutcome, 'done'>;
      readonly reason: NonNullable<AssistRecord['reason']>;
      readonly ms: number;
    };

export type Refused = { readonly refused: AssistRefusal };

export interface AssistCoordinatorOptions {
  /** Says that there is work to claim. It carries nothing about the work. */
  readonly announce: () => void;
  readonly now?: () => number;
  readonly id?: () => string;
  /** Runs `task` in `ms` and returns what stops it. */
  readonly schedule?: (task: () => void, ms: number) => () => void;
}

interface Helper {
  client: AssistClient;
  offer: AssistOffer;
  grant: AssistGrant;
  done: number;
}

interface Work {
  readonly jobId: string;
  readonly request: AssistRequest<unknown>;
  readonly startedAt: number;
  readonly endsAt: number;
  readonly answer: Promise<AssistAnswer<unknown>>;
  readonly settle: (answer: AssistAnswer<unknown>) => void;
  /** Clients that had it and lost it. They do not get the same work twice. */
  readonly tried: Set<string>;
  fence: number;
  lease?: { readonly clientId: string; readonly until: number };
  stop?: () => void;
}

const RECENT = 20;
/** A client that sends back what the hub does not take is not asked again for this long. */
const DISTRUST_MS = 10 * 60_000;

const timer = (task: () => void, ms: number): (() => void) => {
  const handle: unknown = setTimeout(task, ms);
  // Node keeps the process alive for a timer. This one is never a reason to.
  if (typeof handle === 'object' && handle !== null) {
    const unref: unknown = Reflect.get(handle, 'unref');
    if (typeof unref === 'function') Reflect.apply(unref, handle, []);
  }
  return () => clearTimeout(handle as ReturnType<typeof setTimeout>);
};

/**
 * Gives small pieces of the hub's own work to clients that offered help, one helper at a time and
 * for a short time. It keeps nothing: after a restart, or on another hub that took over, an old
 * piece of work is unknown and its output is not taken.
 */
export class AssistCoordinator {
  private readonly helpers = new Map<string, Helper>();
  private readonly distrusted = new Map<string, number>();
  private readonly work = new Map<string, Work>();
  private readonly records: AssistRecord[] = [];
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly schedule: NonNullable<AssistCoordinatorOptions['schedule']>;
  private readonly stopped = new Set<string>();
  private allowed = false;

  constructor(private readonly options: AssistCoordinatorOptions) {
    this.now = options.now ?? Date.now;
    this.id = options.id ?? (() => globalThis.crypto.randomUUID());
    this.schedule = options.schedule ?? timer;
  }

  get isAllowed(): boolean {
    return this.allowed;
  }

  /**
   * Switches help on or off for the hub. Off ends every grant and the work that is going on. The
   * clients in `stopped` do not get one while it is on.
   */
  allow(allowed: boolean, stopped: Iterable<string> = []): void {
    this.allowed = allowed;
    this.stopped.clear();
    for (const clientId of stopped) this.stopped.add(clientId);
    if (allowed) return;
    this.helpers.clear();
    for (const work of this.work.values()) this.end(work, 'alone', 'stopped');
  }

  offer(client: AssistClient, offer: AssistOffer): AssistGrant | Refused {
    const refused = (refusal: AssistRefusal): Refused => {
      this.withdraw(client.clientId);
      return { refused: refusal };
    };
    if (!this.allowed || (client.role !== 'admin' && client.role !== 'member'))
      return refused('not_allowed');
    if (this.stopped.has(client.clientId)) return refused('not_allowed');
    if ((this.distrusted.get(client.clientId) ?? 0) > this.now()) return refused('not_allowed');
    if (offer.schema > ASSIST_SCHEMA) return refused('schema_unsupported');
    if (offer.tasks.length === 0) return refused('task_unsupported');
    const tasks = offer.tasks.filter((task) => !unsuitable(task, offer.conditions));
    if (tasks.length === 0)
      return refused(unsuitable(offer.tasks[0], offer.conditions) ?? 'task_unsupported');
    this.expire();
    const known = this.helpers.get(client.clientId);
    if (!known && this.helpers.size >= ASSIST_LIMITS.helpers) return refused('too_many_helpers');
    const grant: AssistGrant = {
      schema: offer.schema,
      homeId: client.homeId,
      tasks,
      expiresAt: this.now() + ASSIST_LIMITS.offerSeconds * 1_000,
    };
    this.helpers.set(client.clientId, { client, offer, grant, done: known?.done ?? 0 });
    return grant;
  }

  /** An administrator does not want help from this client. */
  stop(clientId: string): void {
    this.stopped.add(clientId);
    this.withdraw(clientId);
  }

  get stoppedClients(): readonly string[] {
    return [...this.stopped];
  }

  /** The client stopped helping, was signed out or lost its rights. */
  withdraw(clientId: string): void {
    this.helpers.delete(clientId);
    for (const work of this.work.values())
      if (work.lease?.clientId === clientId) this.hand(work, clientId, 'released');
  }

  /**
   * Has `request` done by a helper. It always answers, and says so at once when nobody can help,
   * so the hub does the work alone or goes without it.
   */
  request<T>(request: AssistRequest<T>): Promise<AssistAnswer<T>> {
    for (const work of this.work.values())
      if (work.request.key === request.key) return work.answer as Promise<AssistAnswer<T>>;
    const startedAt = this.now();
    if (!this.allowed || this.work.size >= ASSIST_LIMITS.jobs || !this.anyoneFor(request.task))
      return Promise.resolve({ outcome: 'alone', reason: 'nobody', ms: 0 });
    let settle: Work['settle'] = () => {};
    const answer = new Promise<AssistAnswer<unknown>>((resolve) => (settle = resolve));
    const work: Work = {
      jobId: this.id(),
      request: request as AssistRequest<unknown>,
      startedAt,
      endsAt: startedAt + request.timeoutMs,
      answer,
      settle,
      tried: new Set(),
      fence: 0,
    };
    this.work.set(work.jobId, work);
    this.offerWork(work);
    return answer as Promise<AssistAnswer<T>>;
  }

  /** The next piece of work for this client. It is the only one to have it from now on. */
  claim(clientId: string): AssistJob | Refused | undefined {
    const helper = this.current(clientId);
    if (!helper) return { refused: 'grant_missing' };
    for (const work of this.work.values()) {
      if (work.lease?.clientId === clientId) return this.view(work, helper, work.lease.until);
      if (work.lease || work.tried.has(clientId)) continue;
      if (!helper.grant.tasks.includes(work.request.task)) continue;
      work.fence += 1;
      return this.view(work, helper, this.lease(work, clientId));
    }
    return undefined;
  }

  /** The helper goes on with it. */
  renew(clientId: string, jobId: string, fence: number): AssistJob | Refused {
    const held = this.held(clientId, jobId, fence);
    if ('refused' in held) return held;
    const helper = this.current(clientId);
    if (!helper) return { refused: 'grant_missing' };
    return this.view(held, helper, this.lease(held, clientId));
  }

  /** The helper cannot go on: it leaves the network, goes to the background or runs low. */
  release(clientId: string, jobId: string, fence: number): Refused | undefined {
    const held = this.held(clientId, jobId, fence);
    if ('refused' in held) return held;
    this.hand(held, clientId, 'released');
    return undefined;
  }

  complete(
    clientId: string,
    jobId: string,
    fence: number,
    output: unknown,
  ): Refused | { readonly count: number } {
    const held = this.held(clientId, jobId, fence);
    if ('refused' in held) return held;
    const helper = this.current(clientId);
    if (!helper) return { refused: 'grant_missing' };
    const size = JSON.stringify(output)?.length ?? 0;
    const refusal: AssistRefusal | undefined =
      size > ASSIST_LIMITS.outputBytes ? 'output_too_large' : undefined;
    const value = refusal ? undefined : held.request.accept(output, helper.client);
    if (value === undefined) {
      this.distrusted.set(clientId, this.now() + DISTRUST_MS);
      this.helpers.delete(clientId);
      const reason = refusal ?? 'output_invalid';
      this.hand(held, clientId, reason);
      return { refused: reason };
    }
    helper.done += 1;
    const count = held.request.count?.(value) ?? 1;
    this.end(held, 'done', undefined, { value, count, helper: helper.client.name });
    return { count };
  }

  private view(work: Work, helper: Helper, leaseUntil: number): AssistJob {
    return {
      jobId: work.jobId,
      task: work.request.task,
      schema: helper.grant.schema,
      fence: work.fence,
      leaseUntil,
      endsAt: work.endsAt,
      payload: work.request.payload,
    };
  }

  helperViews(): AssistHelperView[] {
    this.expire();
    return [...this.helpers.values()].map(({ client, offer, grant, done }) => ({
      clientId: client.clientId,
      name: client.name,
      surface: offer.surface,
      tasks: grant.tasks,
      expiresAt: grant.expiresAt,
      working: [...this.work.values()].some((work) => work.lease?.clientId === client.clientId),
      done,
    }));
  }

  recent(): readonly AssistRecord[] {
    return [...this.records];
  }

  get tasks(): readonly AssistTask[] {
    return ASSIST_TASKS;
  }

  /** Lets everything go, such as when another hub takes over. */
  close(): void {
    this.allow(false);
    this.distrusted.clear();
  }

  private expire(): void {
    const now = this.now();
    for (const [clientId, helper] of this.helpers)
      if (helper.grant.expiresAt <= now) this.helpers.delete(clientId);
    for (const [clientId, until] of this.distrusted)
      if (until <= now) this.distrusted.delete(clientId);
  }

  private current(clientId: string): Helper | undefined {
    this.expire();
    return this.helpers.get(clientId);
  }

  private anyoneFor(task: AssistTask, tried?: ReadonlySet<string>): boolean {
    this.expire();
    return [...this.helpers.values()].some(
      ({ client, grant }) => grant.tasks.includes(task) && !tried?.has(client.clientId),
    );
  }

  private held(clientId: string, jobId: string, fence: number): Work | Refused {
    const work = this.work.get(jobId);
    if (!work) return { refused: 'job_unknown' };
    if (work.lease?.clientId !== clientId || work.fence !== fence || work.lease.until < this.now())
      return { refused: 'lease_lost' };
    return work;
  }

  /** Tells the helpers about it, and gives up when none takes it. */
  private offerWork(work: Work): void {
    work.lease = undefined;
    const wait = Math.min(ASSIST_LIMITS.pickupMs, work.endsAt - this.now());
    this.watch(work, wait, () => this.end(work, 'alone', 'nobody'));
    this.options.announce();
  }

  private lease(work: Work, clientId: string): number {
    const until = Math.min(this.now() + ASSIST_LIMITS.leaseMs, work.endsAt);
    work.lease = { clientId, until };
    this.watch(work, until - this.now(), () => this.hand(work, clientId, 'timeout'));
    return until;
  }

  /** Takes it from a helper, and gives it to another when there is one and time for it. */
  private hand(work: Work, clientId: string, reason: NonNullable<AssistRecord['reason']>): void {
    work.tried.add(clientId);
    const time = work.endsAt - this.now();
    if (time > ASSIST_LIMITS.pickupMs && this.anyoneFor(work.request.task, work.tried))
      this.offerWork(work);
    else this.end(work, reason.startsWith('output_') ? 'refused' : 'alone', reason);
  }

  private watch(work: Work, ms: number, task: () => void): void {
    work.stop?.();
    work.stop = this.schedule(task, Math.max(0, ms));
  }

  private end(
    work: Work,
    outcome: AssistOutcome,
    reason?: AssistRecord['reason'],
    done?: { readonly value: unknown; readonly count: number; readonly helper: string },
  ): void {
    if (!this.work.delete(work.jobId)) return;
    work.stop?.();
    const ms = this.now() - work.startedAt;
    this.records.unshift({
      at: this.now(),
      task: work.request.task,
      outcome,
      ms,
      ...(done ? { helper: done.helper, count: done.count } : {}),
      ...(reason ? { reason } : {}),
    });
    this.records.length = Math.min(this.records.length, RECENT);
    work.settle(
      done
        ? { outcome: 'done', value: done.value, ms }
        : { outcome: outcome === 'refused' ? 'refused' : 'alone', reason: reason ?? 'nobody', ms },
    );
  }
}
