/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
export interface PcmUplinkBatch {
  readonly pcm: Buffer;
  readonly ptsUs: number;
}

/** Only actual asynchronous backpressure consumes queue capacity; writable sockets drain synchronously. */
export class PcmUplinkQueue {
  private readonly batches: PcmUplinkBatch[] = [];
  private readonly capacityWaiters = new Set<() => void>();
  private inFlight = false;
  private stopped = false;
  sentChunks = 0;
  sentBytes = 0;
  droppedChunks = 0;
  droppedBytes = 0;
  maxQueued = 0;

  constructor(
    private readonly options: {
      readonly capacity: number;
      readonly deliver: (batch: PcmUplinkBatch) => void | Promise<unknown>;
      readonly onSent: () => void;
      readonly onError: (error: unknown) => void;
    },
  ) {}

  get queued(): number {
    return this.batches.length + Number(this.inFlight);
  }

  async push(batch: PcmUplinkBatch): Promise<boolean> {
    while (!this.stopped && this.queued >= this.options.capacity) {
      await new Promise<void>((resolve) => this.capacityWaiters.add(resolve));
    }
    if (this.stopped) return false;
    this.batches.push(batch);
    this.maxQueued = Math.max(this.maxQueued, this.queued);
    this.drain();
    return true;
  }

  private notifyCapacity(): void {
    if (this.stopped || this.queued >= this.options.capacity) return;
    for (const resolve of this.capacityWaiters) resolve();
    this.capacityWaiters.clear();
  }

  private drain(): void {
    while (!this.stopped && !this.inFlight) {
      const batch = this.batches.shift();
      if (!batch) return;
      this.inFlight = true;
      const complete = () => {
        this.sentChunks++;
        this.sentBytes += batch.pcm.byteLength;
        this.options.onSent();
      };
      const finish = (result?: { readonly error: unknown }) => {
        this.inFlight = false;
        if (this.stopped) return;
        if (result) {
          this.stop();
          this.options.onError(result.error);
          return;
        }
        try {
          complete();
        } catch (error) {
          this.stop();
          this.options.onError(error);
          return;
        }
        this.notifyCapacity();
        this.drain();
      };
      try {
        const pending = this.options.deliver(batch);
        if (pending) {
          void pending.then(
            () => finish(),
            (error: unknown) => finish({ error }),
          );
          return;
        }
        complete();
        this.inFlight = false;
        this.notifyCapacity();
      } catch (error) {
        this.inFlight = false;
        this.stop();
        this.options.onError(error);
        return;
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.batches.length = 0;
    for (const resolve of this.capacityWaiters) resolve();
    this.capacityWaiters.clear();
  }
}
