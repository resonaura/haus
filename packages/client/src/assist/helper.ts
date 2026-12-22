/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  ASSIST_LIMITS,
  ASSIST_SCHEMA,
  ASSIST_TOPIC,
  parseAssistJob,
  parseListenRequest,
  unsuitable,
  type AssistConditions,
  type AssistHelperState,
  type AssistJob,
  type AssistRefusal,
  type AssistStatus,
  type AssistSurface,
  type AssistTask,
  type ListenReport,
  type ListenRequest,
} from '@haus/core/assist';
import { hubRoutePath, HUB_ROUTES, type HubRouteName } from '@haus/core/hub';
import { isRecord } from '@haus/core/record';
import type { HubApi } from '@haus/host/hub/home';

/** What a platform brings to help a hub with. A task that it cannot do is missing. */
export interface AssistDevice {
  readonly surface: AssistSurface;
  conditions(): AssistConditions | Promise<AssistConditions>;
  /** Tells about a change of the network or of the power. */
  watch?(changed: () => void): () => void;
  /** Listens for announcements of devices on the local network. */
  readonly listen?: (request: ListenRequest, signal: AbortSignal) => Promise<ListenReport>;
}

/** Whether the person has let this device help this home. Kept on the device. */
export interface AssistConsent {
  read(): Promise<boolean>;
  write(enabled: boolean): Promise<void>;
}

export interface AssistHelperOptions {
  readonly api: HubApi;
  readonly device: AssistDevice;
  readonly consent: AssistConsent;
}

const isRefused = (value: unknown): value is { readonly refused: AssistRefusal } =>
  isRecord(value) && typeof value.refused === 'string';

const statusOf = (error: unknown): unknown =>
  isRecord(error) || error instanceof Error ? Reflect.get(error, 'status') : undefined;

/**
 * Helps the hub of one home while the app is in front, the person allows it and the device is on
 * the same network with power to spare. The hub decides what there is to do and checks what comes
 * back. Everything here stops at once when any of that ends.
 */
export class AssistHelper {
  private readonly listeners = new Set<() => void>();
  private state: AssistHelperState;
  private active = false;
  private disposed = false;
  private offered = false;
  private offering?: Promise<void>;
  private again?: ReturnType<typeof setTimeout>;
  private stopWatching?: () => void;
  private work?: { readonly job: AssistJob; readonly abort: AbortController };
  private claiming = false;

  constructor(private readonly options: AssistHelperOptions) {
    this.state = { able: this.tasks().length > 0, enabled: false, doing: 'nothing' };
  }

  getSnapshot = (): AssistHelperState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads what the person chose and whether this hub can be helped at all. */
  async start(): Promise<void> {
    const enabled = await this.options.consent.read().catch(() => false);
    this.update({ enabled });
    await this.refresh();
  }

  /** Asks the hub who helps it. */
  async refresh(): Promise<void> {
    try {
      const status = (await this.call('assist')) as AssistStatus;
      this.update({ supported: true, status });
    } catch (error) {
      // Without a route there is nothing to help with. Without rights there is nothing to show.
      if ([403, 404, 501].includes(Number(statusOf(error)))) this.update({ supported: false });
      return;
    }
    await this.offer();
  }

  /** The app came to the front or left it. A phone in a pocket promises nothing. */
  setActive(active: boolean): void {
    if (this.active === active || this.disposed) return;
    this.active = active;
    if (active) {
      this.stopWatching = this.options.device.watch?.(() => void this.offer());
      if (this.state.supported) void this.refresh();
      else if (this.state.supported === undefined) void this.start();
    } else {
      this.stopWatching?.();
      this.stopWatching = undefined;
      void this.stop();
    }
  }

  /** The person lets this device help, or not any more. */
  async setEnabled(enabled: boolean): Promise<void> {
    await this.options.consent.write(enabled);
    this.update({ enabled, paused: undefined });
    if (enabled) await this.offer();
    else await this.stop();
    await this.refresh();
  }

  /** An administrator lets the devices of the home help this hub, or stops all of them. */
  async setAllowed(allowed: boolean): Promise<void> {
    const status = (await this.call('assistAllow', {}, { allowed })) as AssistStatus;
    this.update({ status });
    await this.offer();
  }

  async remove(clientId: string): Promise<void> {
    await this.call('assistRemove', { clientId });
    await this.refresh();
  }

  /** The hub said that something changed about its helpers, or that there is work. */
  receive(topic: string): void {
    if (topic !== ASSIST_TOPIC || !this.active || !this.state.supported) return;
    if (this.offered) void this.take();
    else void this.refresh();
  }

  dispose(): void {
    if (this.disposed) return;
    this.setActive(false);
    this.disposed = true;
    this.listeners.clear();
  }

  private update(patch: Partial<AssistHelperState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private call(
    name: HubRouteName,
    params?: Readonly<Record<string, string>>,
    body?: unknown,
  ): Promise<unknown> {
    const { method } = HUB_ROUTES[name];
    return this.options.api(hubRoutePath(name, params), {
      method,
      ...(body === undefined ? {} : { body }),
    });
  }

  private tasks(): AssistTask[] {
    return this.options.device.listen ? ['discovery.lan'] : [];
  }

  private get willing(): boolean {
    return this.active && !this.disposed && this.state.enabled && this.state.supported === true;
  }

  /** Offers help, or takes the offer back when the device is not fit for it any more. */
  private offer(): Promise<void> {
    this.offering ??= this.makeOffer().finally(() => (this.offering = undefined));
    return this.offering;
  }

  private async makeOffer(): Promise<void> {
    clearTimeout(this.again);
    const tasks = this.tasks();
    if (!this.willing || tasks.length === 0) return;
    const conditions = await this.options.device.conditions();
    if (!this.willing) return;
    const reason = unsuitable(tasks[0], conditions);
    if (reason) {
      await this.withdraw();
      return this.update({ doing: 'nothing', paused: reason });
    }
    try {
      const { surface } = this.options.device;
      const answer = await this.call(
        'assistOffer',
        {},
        { schema: ASSIST_SCHEMA, surface, tasks, conditions },
      );
      if (!this.willing) return await this.withdraw(true);
      this.offered = !isRefused(answer);
      if (isRefused(answer)) return this.update({ doing: 'nothing', paused: answer.refused });
      this.update({ doing: this.work ? 'working' : 'waiting', paused: undefined });
      // The offer runs out by itself when the app is killed.
      this.again = setTimeout(() => void this.offer(), (ASSIST_LIMITS.offerSeconds * 1_000) / 2);
      void this.take();
    } catch {
      // The hub is away. The home reconnects and the next notice or offer starts over.
      this.offered = false;
      this.update({ doing: 'nothing' });
      if (this.willing) this.again = setTimeout(() => void this.offer(), 30_000);
    }
  }

  private async withdraw(force = false): Promise<void> {
    clearTimeout(this.again);
    this.work?.abort.abort();
    if (!this.offered && !force) return;
    this.offered = false;
    await this.call('assistStop').catch(() => undefined);
  }

  private async stop(): Promise<void> {
    this.update({ doing: 'nothing' });
    await this.withdraw();
  }

  /** Takes work until there is none. One piece at a time. */
  private async take(): Promise<void> {
    if (this.claiming || this.work) return;
    this.claiming = true;
    try {
      while (this.willing && this.offered) {
        const answer = await this.call('assistClaim');
        if (isRefused(answer)) {
          this.offered = false;
          if (answer.refused === 'grant_missing') void this.offer();
          return;
        }
        const job = isRecord(answer) ? parseAssistJob(answer.job) : undefined;
        if (!job) return;
        await this.run(job);
      }
    } catch {
      // The hub gives the work to somebody else, or does it alone.
    } finally {
      this.claiming = false;
    }
  }

  private async run(job: AssistJob): Promise<void> {
    const abort = new AbortController();
    this.work = { job, abort };
    this.update({ doing: 'working' });
    const at = { jobId: job.jobId };
    const { fence } = job;
    const renew = setInterval(() => {
      void this.call('assistRenew', at, { fence })
        .then((answer) => isRefused(answer) && abort.abort())
        .catch(() => undefined);
    }, ASSIST_LIMITS.leaseMs / 3);
    try {
      const output = await this.perform(job, abort.signal);
      if (abort.signal.aborted) throw new Error('assist_stopped');
      const answer = await this.call('assistOutput', at, { fence, output });
      if (isRefused(answer) && answer.refused.startsWith('output_'))
        this.update({ paused: answer.refused });
    } catch {
      // Somebody else can have it now instead of after the lease.
      await this.call('assistRelease', at, { fence }).catch(() => undefined);
    } finally {
      clearInterval(renew);
      this.work = undefined;
      this.update({ doing: this.willing && this.offered ? 'waiting' : 'nothing' });
    }
  }

  private async perform(job: AssistJob, signal: AbortSignal): Promise<unknown> {
    const { listen } = this.options.device;
    const request = parseListenRequest(job.payload);
    if (job.schema > ASSIST_SCHEMA || job.task !== 'discovery.lan' || !listen || !request)
      throw new Error('assist_unsupported');
    return listen(request, signal);
  }
}
