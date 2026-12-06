/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { ChildProcess } from 'node:child_process';
import { Writable } from 'node:stream';
import type { MediaRuntime } from '../../pipeline/tools.js';
import type { AudioOutputClock, PcmFrame, PcmOutput } from '../output.js';

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function completion() {
  const handlers: { resolve?: () => void; reject?: (error: unknown) => void } = {};
  const promise = new Promise<void>((resolve, reject) => {
    handlers.resolve = resolve;
    handlers.reject = reject;
  });
  // Promise executors run synchronously, including on the ES2023 package target.
  if (!handlers.resolve || !handlers.reject)
    throw new Error('Audio completion was not initialized.');
  return { promise, resolve: handlers.resolve, reject: handlers.reject };
}

/** Framed PCM and independent mute controls; one process owns the output device for this decode. */
export class NativePcmOutput implements PcmOutput {
  static async open(
    runtime: MediaRuntime,
    signal: AbortSignal,
    options: {
      testNull?: boolean;
      live?: boolean;
      loopbackSinkPath?: string;
      deviceSelector?: string;
      channels?: number;
      sampleRate?: number;
      onTelemetry?: (data: Readonly<Record<string, unknown>>) => void;
    } = {},
  ): Promise<NativePcmOutput> {
    signal.throwIfAborted();
    const channels = Math.max(1, Math.min(12, Math.round(options.channels ?? 2)));
    const sampleRate = Math.max(8000, Math.min(192000, Math.round(options.sampleRate ?? 48000)));
    const args: string[] = [];
    if (options.testNull) args.push('--test-null');
    if (options.live) args.push('--live');
    if (options.loopbackSinkPath) args.push('--loopback-sink', options.loopbackSinkPath);
    if (!options.testNull && options.deviceSelector && options.deviceSelector.trim().length > 0) {
      args.push('--device', options.deviceSelector.trim());
    }
    if (channels !== 2) args.push('--channels', String(channels));
    if (sampleRate !== 48000) args.push('--sample-rate', String(sampleRate));

    const output = new NativePcmOutput(
      runtime.spawn('audio', args, {
        stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
      }),
      signal,
      options.onTelemetry,
      channels,
      sampleRate,
    );
    try {
      await output.ready.promise;
      signal.throwIfAborted();
      return output;
    } catch (error) {
      await output.close();
      throw error;
    }
  }

  private readonly ready = completion();
  private readonly drained = completion();
  private readonly queued = completion();
  private readonly completed = completion();
  private readonly firstClock = completion();
  readonly closed = this.completed.promise;
  private readonly pcm: Writable;
  private text = '';
  private failure?: Error;
  private stopping = false;
  private closeJob?: Promise<void>;
  private startAt?: number;
  private _clock?: AudioOutputClock;
  private progressAt = performance.now();
  private hasWritten = false;
  private readonly abort = () => {
    void this.close();
  };
  private readonly watchdog: ReturnType<typeof setInterval>;
  private readonly deadline: ReturnType<typeof setTimeout>;

  private constructor(
    private readonly child: ChildProcess,
    private readonly signal: AbortSignal,
    private readonly telemetry?: (data: Readonly<Record<string, unknown>>) => void,
    private readonly channels = 2,
    private readonly sampleRate = 48000,
  ) {
    const pcm = child.stdio[3];
    if (!(pcm instanceof Writable) || !child.stdin || !child.stdout) {
      child.kill('SIGKILL');
      throw new Error('The audio output has no media pipes.');
    }
    this.pcm = pcm;
    // Both deferred promises have handlers before the process can report a failure.
    void this.ready.promise.catch(() => undefined);
    void this.drained.promise.catch(() => undefined);
    void this.queued.promise.catch(() => undefined);
    void this.firstClock.promise.catch(() => undefined);
    const failed = () => this.fail(new Error('The audio output stopped.'));
    child.once('error', failed);
    child.stdin.on('error', failed);
    pcm.on('error', failed);
    child.stdout.on('data', (bytes: unknown) => {
      if (!Buffer.isBuffer(bytes)) {
        this.fail(new Error('Invalid audio output event.'));
        return;
      }
      this.read(bytes);
    });
    child.once('close', (code) => {
      clearTimeout(this.deadline);
      clearInterval(this.watchdog);
      signal.removeEventListener('abort', this.abort);
      process.removeListener('exit', this.kill);
      if (!this.stopping || code !== 0) this.fail(new Error('The audio output stopped.'));
      this.completed.resolve();
    });
    this.deadline = setTimeout(() => this.fail(new Error('The audio output did not start.')), 5000);
    this.watchdog = setInterval(() => {
      if (
        this.startAt !== undefined &&
        performance.now() - Math.max(this.startAt, this.progressAt) > 3000
      )
        this.fail(new Error('The audio output clock stopped.'));
    }, 200);
    this.watchdog.unref();
    signal.addEventListener('abort', this.abort, { once: true });
    process.once('exit', this.kill);
  }
  private readonly kill = () => {
    this.child.kill('SIGKILL');
  };

  get clock(): AudioOutputClock | undefined {
    return this.failure || this.stopping ? undefined : this._clock;
  }
  private fail(error: Error): void {
    if (this.stopping || this.failure) return;
    this.failure = error;
    this.ready.reject(error);
    this.drained.reject(error);
    this.queued.reject(error);
    this.firstClock.reject(error);
    this.kill();
  }
  private read(bytes: Buffer): void {
    this.text += bytes.toString('utf8');
    if (this.text.length > 32768) {
      this.fail(new Error('Invalid audio output event.'));
      return;
    }
    for (;;) {
      const newline = this.text.indexOf('\n');
      if (newline < 0) return;
      const line = this.text.slice(0, newline);
      this.text = this.text.slice(newline + 1);
      let data: unknown;
      try {
        data = JSON.parse(line);
      } catch {
        this.fail(new Error('Invalid audio output event.'));
        return;
      }
      if (!data || typeof data !== 'object' || !('type' in data)) {
        this.fail(new Error('Invalid audio output event.'));
        return;
      }
      if (data.type === 'ready') {
        clearTimeout(this.deadline);
        this.ready.resolve();
      } else if (data.type === 'unavailable') {
        this.fail(new Error('No native audio output is available.'));
        return;
      } else if (data.type === 'ended') this.drained.resolve();
      else if (data.type === 'queued') this.queued.resolve();
      else if (data.type === 'clock') {
        if (!('time' in data) || !finiteNumber(data.time) || data.time < 0) {
          this.fail(new Error('Invalid audio clock.'));
          return;
        }
        const now = performance.now();
        if (!this._clock || data.time > this._clock.time) this.progressAt = now;
        this._clock = { time: data.time, updatedAt: now };
        this.firstClock.resolve();
      } else {
        this.fail(new Error('Unknown audio output event.'));
        return;
      }
      this.telemetry?.(data);
    }
  }
  private check(): void {
    this.signal.throwIfAborted();
    if (this.failure) throw this.failure;
    if (this.stopping) throw new Error('Audio output is closed.');
  }
  volume(value: number): void {
    this.check();
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Invalid audio volume.');
    const bytes = Buffer.allocUnsafe(5);
    bytes[0] = 1;
    bytes.writeFloatLE(value, 1);
    this.child.stdin?.write(bytes);
  }
  async start(time: number): Promise<void> {
    this.check();
    if (!Number.isFinite(time) || time < 0 || this.startAt !== undefined)
      throw new Error('Invalid audio start time.');
    if (this.hasWritten) await this.queued.promise;
    this.check();
    const bytes = Buffer.allocUnsafe(9);
    bytes[0] = 2;
    bytes.writeDoubleLE(time, 1);
    this.startAt = performance.now();
    this.child.stdin?.write(bytes);
    await this.firstClock.promise;
    this.check();
  }
  sendControlPacket(bytes: Uint8Array): void {
    this.check();
    this.child.stdin?.write(bytes);
  }
  async write(frame: PcmFrame): Promise<void> {
    this.check();
    const bytesPerFrame = this.channels * 4;
    if (!Number.isFinite(frame.time) || frame.samples.byteLength % bytesPerFrame !== 0)
      throw new Error('Invalid audio frame.');
    this.hasWritten = true;
    const maxChunkBytes = Math.floor(64000 / bytesPerFrame) * bytesPerFrame;
    for (let offset = 0; offset < frame.samples.byteLength; offset += maxChunkBytes) {
      this.check();
      const count = Math.min(maxChunkBytes, frame.samples.byteLength - offset);
      const packet = Buffer.allocUnsafe(12 + count);
      packet.writeUInt32LE(count + 8, 0);
      packet.writeDoubleLE(frame.time + offset / (this.sampleRate * bytesPerFrame), 4);
      packet.set(frame.samples.subarray(offset, offset + count), 12);
      await new Promise<void>((resolve, reject) => {
        if (this.stopping || this.failure || this.pcm.destroyed) {
          reject(this.failure ?? new Error('Audio output is closed.'));
          return;
        }
        let settled = false;
        const finish = (err?: Error | null) => {
          if (settled) return;
          settled = true;
          this.pcm.off('close', onClose);
          this.pcm.off('error', onErr);
          if (err) reject(err);
          else resolve();
        };
        const onClose = () => finish(this.failure ?? new Error('Audio output is closed.'));
        const onErr = (err: Error) => finish(err);
        this.pcm.once('close', onClose);
        this.pcm.once('error', onErr);
        this.pcm.write(packet, (error) => finish(error));
      });
    }
  }
  async end(): Promise<void> {
    this.check();
    clearInterval(this.watchdog);
    this.pcm.end();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.drained.promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Audio output did not drain.')), 3500);
        }),
      ]);
      this.stopping = true;
      this.child.stdin?.end();
      await this.closed;
    } finally {
      clearTimeout(timer);
      await this.close();
    }
  }
  close(): Promise<void> {
    this.closeJob ??= (async () => {
      this.stopping = true;
      clearTimeout(this.deadline);
      clearInterval(this.watchdog);
      const error = this.failure ?? new Error('Audio output was closed.');
      this.ready.reject(error);
      this.drained.reject(error);
      this.queued.reject(error);
      this.firstClock.reject(error);
      this.pcm.destroy(error);
      this.child.stdin?.destroy();
      this.kill();
      await this.closed;
    })();
    return this.closeJob;
  }
}
