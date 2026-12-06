/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { CameraWarmStatus } from '@haus/core/transport';

export interface CameraWarmPort {
  touch(active: boolean, signal: AbortSignal): Promise<CameraWarmStatus>;
}

interface Reader {
  readonly controller: AbortController;
  readonly detach: () => void;
}

const cancelled = () =>
  Object.assign(new Error('The camera view was closed.'), { name: 'AbortError' });

/** One warm owner, independent of decoders. History retains only a permitted server lease. */
export class CameraWarmLease {
  private readonly readers = new Set<Reader>();
  private readonly views = new Map<symbol, () => void>();
  private readonly prewarms = new Map<symbol, () => void>();
  private prewarmDenied = false;
  private state?: CameraWarmStatus;
  private possible = false;
  private retiring = false;
  private until = 0;
  private failure?: unknown;
  private failed = false;
  private releaseFailed = false;
  private cycle?: Promise<void>;
  private closing?: Promise<void>;
  private background?: Promise<void>;
  private renewal = false;
  private dirty = false;
  private failing = false;
  private expiry?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly port: CameraWarmPort,
    private readonly options: {
      readonly onError: (error: unknown) => void;
      readonly onIdle?: () => void;
      readonly retentionMs?: number;
      readonly canRetain?: () => boolean;
    },
  ) {}

  get ownerPossible(): boolean {
    return this.possible;
  }
  get hasViews(): boolean {
    return this.views.size > 0 || this.prewarms.size > 0;
  }
  get releasePending(): boolean {
    return this.possible && this.retiring;
  }

  hold(signal: AbortSignal): () => void {
    if (signal.aborted) throw signal.reason ?? cancelled();
    const view = Symbol();
    const stop = () => {
      signal.removeEventListener('abort', stop);
      if (!this.views.delete(view)) return;
      if (!this.views.size) {
        if (this.options.canRetain?.() && this.state?.retentionAllowed) this.retain();
        else {
          this.until = 0;
          clearTimeout(this.expiry);
        }
      }
      if (!this.failing) this.wake();
    };
    this.views.set(view, stop);
    signal.addEventListener('abort', stop, { once: true });
    return stop;
  }

  /** Eagerly warms a wired camera lease in the background; battery cameras release immediately. */
  prewarm(signal: AbortSignal): () => void {
    if (signal.aborted) throw signal.reason ?? cancelled();
    const token = Symbol();
    const stop = () => {
      signal.removeEventListener('abort', stop);
      if (!this.prewarms.delete(token)) return;
      if (!this.failing) this.wake();
    };
    this.prewarms.set(token, stop);
    signal.addEventListener('abort', stop, { once: true });
    if (!this.failing && !this.prewarmDenied) this.wake();
    return stop;
  }

  async acquire(
    signal: AbortSignal,
  ): Promise<{ readonly state: CameraWarmStatus; readonly signal: AbortSignal }> {
    while (this.closing) await this.closing;
    if (signal.aborted) throw signal.reason ?? cancelled();
    const controller = new AbortController();
    const stop = () => this.stop(reader, signal.reason ?? cancelled());
    const reader: Reader = { controller, detach: () => signal.removeEventListener('abort', stop) };
    this.readers.add(reader);
    signal.addEventListener('abort', stop, { once: true });
    this.until = 0;
    clearTimeout(this.expiry);
    try {
      await this.run(true);
      if (controller.signal.aborted) throw controller.signal.reason ?? cancelled();
      if (!this.state?.warm) throw new Error('The camera stream could not be warmed.');
      return { state: this.state, signal: controller.signal };
    } catch (error) {
      this.stop(reader, error);
      throw error;
    }
  }

  private stop(reader: Reader, reason: unknown): void {
    if (!this.readers.delete(reader)) return;
    reader.detach();
    reader.controller.abort(reason);
    if (!this.readers.size && !this.failing && (this.views.size || this.options.canRetain?.()))
      this.retain();
    if (!this.failing) this.wake();
  }

  private retain(): void {
    clearTimeout(this.expiry);
    const duration = this.options.retentionMs ?? 30_000;
    this.until = Date.now() + duration;
    this.expiry = setTimeout(() => {
      this.until = 0;
      this.wake();
    }, duration);
  }

  private wanted(): boolean {
    return (
      this.readers.size > 0 ||
      (this.prewarms.size > 0 &&
        !this.prewarmDenied &&
        (this.state === undefined || this.state.retentionAllowed === true)) ||
      ((this.views.size > 0 || this.options.canRetain?.() === true) &&
        this.state?.retentionAllowed === true &&
        this.until > Date.now())
    );
  }

  private wake(): void {
    this.dirty = true;
    if (this.failed) return;
    const job = this.run();
    if (this.background === job) return;
    this.background = job;
    void job.catch((error: unknown) => this.options.onError(error));
  }

  private async request(active: boolean, timeout: number): Promise<CameraWarmStatus> {
    // Caller cancellation cannot discard an uncertain acquire; finish it, then release that owner.
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error('Camera warm request timed out.')),
      timeout,
    );
    try {
      return await this.port.touch(active, controller.signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private run(retry = false): Promise<void> {
    if (this.cycle) return this.cycle;
    if (retry) this.failed = false;
    if (this.failed) return Promise.reject(this.failure);
    const cycle = Promise.resolve()
      .then(async () => {
        for (;;) {
          this.dirty = false;
          if (this.retiring && this.possible) await this.release();
          if (this.wanted()) {
            if (!this.state?.warm || this.renewal) {
              const renewal = this.renewal;
              this.renewal = false;
              this.possible = true;
              const state = await this.request(true, renewal ? 8000 : 20_000);
              if (!state.warm) throw new Error('The camera stream could not be warmed.');
              this.state = state;
              if (!state.retentionAllowed && !this.readers.size && this.prewarms.size > 0)
                this.prewarmDenied = true;
              this.armHeartbeat();
              continue;
            }
          } else if (this.possible) {
            await this.release();
            continue;
          }
          if (!this.dirty) return;
        }
      })
      .catch((error: unknown) => {
        this.failure = error;
        this.failed = true;
        this.retiring = this.possible;
        this.failing = true;
        this.until = 0;
        clearTimeout(this.expiry);
        clearTimeout(this.heartbeat);
        for (const reader of this.readers) this.stop(reader, error);
        this.failing = false;
        throw error;
      })
      .finally(() => {
        if (this.cycle === cycle) this.cycle = undefined;
        if (this.dirty && !this.failed) this.wake();
        if (!this.possible && !this.readers.size && !this.views.size && !this.prewarms.size)
          this.options.onIdle?.();
      });
    this.cycle = cycle;
    return cycle;
  }

  private async release(): Promise<void> {
    clearTimeout(this.heartbeat);
    this.releaseFailed = false;
    try {
      await this.request(false, 5000);
    } catch (error) {
      this.releaseFailed = true;
      throw error;
    }
    this.possible = false;
    this.retiring = false;
    this.state = undefined;
    this.renewal = false;
  }

  private armHeartbeat(): void {
    clearTimeout(this.heartbeat);
    this.heartbeat = setTimeout(() => {
      if (!this.possible || !this.wanted()) return;
      this.renewal = true;
      this.wake();
    }, 20_000);
  }

  async flush(): Promise<void> {
    // A failed renewal can still retire successfully; only confirmed release permits a retry.
    try {
      await this.cycle;
    } catch (error) {
      if (this.releaseFailed) throw error;
      await this.run(true);
    }
    if (this.failed && this.releaseFailed) throw this.failure;
    await this.run(true);
    while (this.cycle) await this.cycle;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    const closing = Promise.resolve()
      .then(async () => {
        this.failing = true;
        for (const stop of this.views.values()) stop();
        for (const stop of this.prewarms.values()) stop();
        this.until = 0;
        clearTimeout(this.expiry);
        clearTimeout(this.heartbeat);
        for (const reader of this.readers) this.stop(reader, cancelled());
        this.failing = false;
        // This explicit close may retry a previously failed cleanup with the same owner.
        try {
          await this.cycle;
        } catch (error) {
          if (!this.possible) throw error;
        }
        await this.run(true);
        while (this.cycle) await this.cycle;
      })
      .finally(() => {
        if (this.closing === closing) this.closing = undefined;
      });
    this.closing = closing;
    return closing;
  }
}
