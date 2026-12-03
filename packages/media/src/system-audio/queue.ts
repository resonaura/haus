/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
export interface PcmUplinkBatch {
  readonly pcm: Buffer;
  readonly ptsUs: number;
}

/** Only actual asynchronous backpressure consumes queue capacity; writable sockets drain synchronously. */
export class PcmUplinkQueue {
  private readonly batches: PcmUplinkBatch[] = [];
  private waiting = false;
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
    return this.batches.length;
  }

  push(batch: PcmUplinkBatch): void {
    if (this.stopped) return;
    if (this.batches.length >= this.options.capacity) {
      const old = this.batches.shift();
      if (old) {
        this.droppedChunks++;
        this.droppedBytes += old.pcm.byteLength;
      }
    }
    this.batches.push(batch);
    this.maxQueued = Math.max(this.maxQueued, this.batches.length);
    this.drain();
  }

  private drain(): void {
    while (!this.stopped && !this.waiting) {
      const batch = this.batches.shift();
      if (!batch) return;
      const complete = () => {
        this.sentChunks++;
        this.sentBytes += batch.pcm.byteLength;
        this.options.onSent();
      };
      try {
        const pending = this.options.deliver(batch);
        if (pending) {
          this.waiting = true;
          void pending
            .then(() => {
              if (this.stopped) return;
              complete();
              this.waiting = false;
              this.drain();
            })
            .catch((error: unknown) => {
              this.stop();
              this.options.onError(error);
            });
          return;
        }
        complete();
      } catch (error) {
        this.stop();
        this.options.onError(error);
        return;
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.batches.length = 0;
  }
}
