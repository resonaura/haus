/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { Readable } from 'node:stream';
import type { MediaRuntime } from '../../pipeline/tools.js';
import {
  openAudioOutput,
  type PcmFrame,
  type PcmOutput,
  type PlaybackAudioOptions,
  type PlaybackAudioState,
} from '../output.js';
import { AudioTimestamps, readPcm } from './timing.js';

const SAMPLE_BYTES = 8,
  RATE = 48000,
  QUEUE_FRAMES = RATE / 4;

/** One source clock and one output owner; a failed audio device never tears down camera video. */
export class DecodedAudio {
  private readonly timing = new AudioTimestamps((present) => this.mapped(present));
  private output?: PcmOutput;
  private opening?: Promise<void>;
  private starting?: Promise<void>;
  private pumping?: Promise<void>;
  private reading: Promise<void> = Promise.resolve();
  private disposing?: Promise<void>;
  private pipe?: Readable;
  private readonly queue: PcmFrame[] = [];
  private queued = 0;
  private space?: () => void;
  private origin?: number;
  private presented?: number;
  private started = false;
  private failed = false;
  private closing = false;
  private ending = false;
  private hasSamples = false;
  private state?: PlaybackAudioState;
  private lastVolume?: number;
  private controlsTimer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly runtime: MediaRuntime,
    private readonly options: PlaybackAudioOptions,
    private readonly signal: AbortSignal,
    private readonly live: boolean,
    private readonly seek = 0,
  ) {}

  setOrigin(time: number): void {
    this.origin ??= time;
    this.wake();
  }
  readTiming(bytes: Buffer): void {
    if (this.failed || this.closing) return;
    try {
      this.timing.read(bytes);
    } catch {
      this.fail();
    }
  }
  finishTiming(): void {
    this.timing.finish();
  }
  attach(pipe: Readable): void {
    this.pipe = pipe;
    this.reading = (async () => {
      try {
        for await (const frame of readPcm(pipe, this.timing)) {
          if (this.closing || this.signal.aborted) break;
          if (this.failed) continue;
          this.hasSamples = true;
          this.mapped(true);
          while (
            this.origin !== undefined &&
            (!this.live || this.started) &&
            this.queued >= QUEUE_FRAMES &&
            !this.closing &&
            !this.failed
          )
            await new Promise<void>((resolve) => {
              this.space = resolve;
            });
          if (this.closing || this.failed) continue;
          this.queue.push(frame);
          this.queued += frame.samples.byteLength / SAMPLE_BYTES;
          // Drain pre-roll and live device initialization without delaying the first picture.
          while (
            this.queue.length > 1 &&
            (this.origin === undefined || (this.live && !this.started)) &&
            this.queued > QUEUE_FRAMES
          )
            this.shift();
          this.updateState();
          this.kick();
        }
      } catch {
        if (!this.closing && !this.signal.aborted) this.fail();
      } finally {
        if (!this.hasSamples && !this.failed && !this.signal.aborted) this.emit('missing');
      }
    })();
  }
  private mapped(present: boolean): void {
    if (this.failed || this.closing) return;
    if (!present) {
      this.emit('missing');
      return;
    }
    if (this.opening) return;
    this.emit('connecting');
    this.opening = (async () => {
      try {
        const output = await (this.options.output ?? openAudioOutput)(this.runtime, this.signal);
        if (this.closing || this.failed || this.signal.aborted) {
          await output.close();
          return;
        }
        this.output = output;
        void output.closed.then(() => {
          if (!this.closing && !this.ending && !this.signal.aborted) this.fail();
        });
        this.volume();
        this.updateState();
        this.controlsTimer = setInterval(() => {
          try {
            this.volume();
          } catch {
            this.fail();
          }
        }, 20);
        this.controlsTimer.unref();
        if (this.presented !== undefined) await this.activate(this.presented);
      } catch {
        if (!this.closing && !this.signal.aborted) this.fail();
      }
    })();
  }
  private updateState(): void {
    if (this.output && this.hasSamples && !this.failed) this.emit('available');
  }
  private emit(state: PlaybackAudioState): void {
    if (state === this.state) return;
    this.state = state;
    this.options.onState?.(state);
  }
  private volume(): void {
    if (!this.output || this.failed || this.closing) return;
    const controls = this.options.controls();
    if (
      typeof controls.muted !== 'boolean' ||
      !Number.isFinite(controls.volume) ||
      controls.volume < 0 ||
      controls.volume > 1
    )
      throw new Error('Invalid playback audio controls.');
    const volume = controls.muted ? 0 : controls.volume;
    if (volume !== this.lastVolume) {
      this.output.volume(volume);
      this.lastVolume = volume;
    }
  }
  private shift(): PcmFrame | undefined {
    const frame = this.queue.shift();
    if (frame) this.queued -= frame.samples.byteLength / SAMPLE_BYTES;
    this.wake();
    return frame;
  }
  private wake(): void {
    this.space?.();
    this.space = undefined;
  }
  private normalize(frame: PcmFrame, minimum: number): PcmFrame | undefined {
    if (this.origin === undefined) return undefined;
    const time = frame.time - this.origin + this.seek;
    const trim = Math.max(0, Math.round((minimum - time) * RATE));
    if (trim >= frame.samples.byteLength / SAMPLE_BYTES) return undefined;
    return { time: time + trim / RATE, samples: frame.samples.subarray(trim * SAMPLE_BYTES) };
  }

  /** Device initialization overlaps decoding; ordered recordings keep their initial audio. */
  async prepare(): Promise<void> {
    await this.opening;
    this.signal.throwIfAborted();
  }
  async presentedFrame(time: number): Promise<void> {
    this.presented = time;
    if (!this.started && this.output && !this.failed) await this.activate(time);
  }
  private async activate(time: number): Promise<void> {
    if (this.starting) return this.starting;
    if (this.started || !this.output || this.failed || this.closing) return;
    this.started = true;
    const output = this.output;
    this.starting = (async () => {
      try {
        // Prime a real first packet before starting the hardware clock; an initial audio gap stays silence.
        let first: PcmFrame | undefined;
        while (this.queue.length && !first) {
          const raw = this.shift();
          if (raw) first = this.normalize(raw, time);
        }
        if (first) await output.write(first);
        await output.start(time);
      } catch {
        if (!this.closing && !this.signal.aborted) this.fail();
      }
    })().finally(() => {
      this.starting = undefined;
      this.kick();
    });
    return this.starting;
  }
  private kick(): void {
    if (
      !this.output ||
      !this.started ||
      this.starting ||
      this.pumping ||
      this.closing ||
      this.failed ||
      !this.queue.length
    )
      return;
    this.pumping = (async () => {
      try {
        while (this.queue.length && this.output && !this.closing && !this.failed) {
          const raw = this.shift();
          if (!raw) break;
          const frame = this.normalize(raw, this.output.clock?.time ?? this.presented ?? this.seek);
          if (frame) await this.output.write(frame);
        }
      } catch {
        if (!this.closing && !this.signal.aborted) this.fail();
      }
    })().finally(() => {
      this.pumping = undefined;
      this.kick();
    });
  }

  /** Interpolate the device sample clock between telemetry packets, including event-loop stalls. */
  playbackTime(): number | undefined {
    const clock = this.output?.clock;
    if (!clock || this.failed || this.closing) return undefined;
    const age = Math.max(0, (performance.now() - clock.updatedAt) / 1000);
    if (age > 1.2) {
      this.fail();
      return undefined;
    }
    return clock.time + age;
  }
  private fail(): void {
    if (this.failed || this.closing) return;
    this.failed = true;
    this.emit('unavailable');
    clearInterval(this.controlsTimer);
    this.queue.length = 0;
    this.queued = 0;
    this.wake();
    this.timing.finish();
    this.pipe?.resume();
    this.disposing = this.output?.close();
  }
  async finish(): Promise<void> {
    this.ending = true;
    await this.reading;
    await this.starting;
    await this.pumping;
    if (this.output && !this.failed && !this.signal.aborted) {
      try {
        await this.output.end();
      } catch {
        this.fail();
      }
    }
  }
  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.controlsTimer);
    this.timing.finish();
    this.queue.length = 0;
    this.queued = 0;
    this.wake();
    await this.output?.close();
    await this.opening;
    await this.starting;
    await this.pumping;
    await this.reading;
    await this.disposing;
  }
}
