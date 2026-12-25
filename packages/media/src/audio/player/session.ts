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
import { LiveDelay } from './delay.js';
import { AudioTimestamps, readContinuousPcm } from './timing.js';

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
  private activePumpToken?: object;
  private reading: Promise<void> = Promise.resolve();
  private disposing?: Promise<void>;
  private pipe?: Readable;
  private readonly delay = new LiveDelay();
  private readonly queue: PcmFrame[] = [];
  private queued = 0;
  private space?: () => void;
  private origin?: number;
  private presented?: number;
  private started = false;
  private primed = false;
  private failed = false;
  private closing = false;
  private ending = false;
  private hasSamples = false;
  private state?: PlaybackAudioState;
  private lastVolume?: number;
  private controlsTimer?: ReturnType<typeof setInterval>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private recoveringOutput = false;
  private outputFailures = 0;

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
        for await (const frame of readContinuousPcm(pipe)) {
          if (this.closing || this.signal.aborted) break;
          if (this.failed) continue;
          this.hasSamples = true;
          this.mapped(true);
          while (
            this.origin !== undefined &&
            !this.live &&
            !this.recoveringOutput &&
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
          // Drain pre-roll and live device initialization without stalling FFmpeg's shared muxer.
          while (
            this.queue.length > 1 &&
            ((this.live && this.queued > RATE) ||
              ((this.origin === undefined ||
                ((this.live || this.recoveringOutput) && (!this.started || this.starting))) &&
                this.queued > QUEUE_FRAMES))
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
    if (this.output || this.opening || this.retryTimer || this.ending) return;
    this.emit('connecting');
    this.opening = Promise.resolve().then(async () => {
      try {
        await this.disposing;
        if (this.closing || this.failed || this.ending || this.signal.aborted) return;
        const output = await (this.options.output ?? openAudioOutput)(this.runtime, this.signal, {
          live: this.live,
        });
        if (this.closing || this.failed || this.ending || this.signal.aborted) {
          await output.close();
          return;
        }
        this.output = output;
        void output.closed.then(() => {
          if (this.output === output && !this.closing && !this.ending && !this.signal.aborted)
            this.retryOutput();
        });
        this.volume();
        if (this.failed || this.output !== output) return;
        this.updateState();
        clearInterval(this.controlsTimer);
        this.controlsTimer = setInterval(() => this.volume(), 20);
        this.controlsTimer.unref();
        if (this.presented !== undefined) await this.activate(this.presented);
      } catch {
        if (!this.closing && !this.signal.aborted) this.retryOutput();
      }
    });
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
    let controls: ReturnType<PlaybackAudioOptions['controls']>;
    try {
      controls = this.options.controls();
    } catch {
      this.fail();
      return;
    }
    if (
      typeof controls.muted !== 'boolean' ||
      !Number.isFinite(controls.volume) ||
      controls.volume < 0 ||
      controls.volume > 1
    ) {
      this.fail();
      return;
    }
    const volume = controls.muted ? 0 : controls.volume;
    if (volume !== this.lastVolume) {
      try {
        this.output.volume(volume);
        this.lastVolume = volume;
      } catch {
        this.retryOutput();
      }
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
    const time = frame.time - this.origin + this.seek + this.delay.value;
    const trim = Math.max(0, Math.round((minimum - time) * RATE));
    if (trim >= frame.samples.byteLength / SAMPLE_BYTES) return undefined;
    return { time: time + trim / RATE, samples: frame.samples.subarray(trim * SAMPLE_BYTES) };
  }

  /** The time of the device now, and not of its last report. */
  private deviceTime(output: PcmOutput): number {
    const clock = output.clock;
    if (!clock) return this.presented ?? this.seek;
    if (!this.live) return clock.time;
    return clock.time + Math.max(0, performance.now() - clock.updatedAt) / 1000;
  }

  /** Device initialization overlaps decoding; ordered recordings keep their initial audio. */
  async prepare(): Promise<void> {
    await this.opening;
    this.signal.throwIfAborted();
  }
  async presentedFrame(time: number, waitForOutput = true): Promise<void> {
    this.presented = time;
    if (!this.started && this.output && !this.failed) {
      const starting = this.activate(time);
      if (waitForOutput) await starting;
      else void starting.catch(() => this.fail());
    }
  }
  private async activate(time: number): Promise<void> {
    if (this.starting) return this.starting;
    if (this.started || !this.output || this.failed || this.closing) return;
    this.started = true;
    const output = this.output;
    const start = time + this.delay.value;
    this.starting = (async () => {
      try {
        // Prime a real first packet before starting the hardware clock; an initial audio gap stays silence.
        let first: PcmFrame | undefined;
        while (this.queue.length && !first) {
          const raw = this.shift();
          if (raw) first = this.normalize(raw, start);
        }
        if (first) await output.write(first);
        const started = output.start(start);
        // The command and primed PCM may already be running while acknowledgement
        // is pending. Keep feeding that owner so it cannot starve its own clock.
        this.primed = true;
        this.kick();
        await started;
        if (this.output === output) this.recoveringOutput = false;
      } catch {
        if (this.output === output && !this.closing && !this.signal.aborted) this.retryOutput();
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
      !this.primed ||
      this.activePumpToken ||
      this.closing ||
      this.failed ||
      !this.queue.length
    )
      return;
    const output = this.output;
    const token = {};
    this.activePumpToken = token;
    this.pumping = (async () => {
      try {
        while (
          this.queue.length &&
          this.output === output &&
          this.activePumpToken === token &&
          !this.closing &&
          !this.failed
        ) {
          const raw = this.shift();
          if (!raw) break;
          const now = this.deviceTime(output);
          if (this.live && this.origin !== undefined && output.clock)
            this.delay.observe(
              now - (raw.time - this.origin + this.delay.value),
              performance.now(),
            );
          const frame = this.normalize(raw, now);
          if (frame) await output.write(frame);
        }
      } catch {
        if (this.output === output && !this.closing && !this.signal.aborted) this.retryOutput();
      }
    })().finally(() => {
      if (this.activePumpToken === token) {
        this.activePumpToken = undefined;
        this.pumping = undefined;
        this.kick();
      }
    });
  }

  /** Interpolate the device sample clock between telemetry packets, including event-loop stalls. */
  playbackTime(): number | undefined {
    if (!this.started || this.starting) return undefined;
    const clock = this.output?.clock;
    if (!clock || this.failed || this.closing) return undefined;
    const age = Math.max(0, (performance.now() - clock.updatedAt) / 1000);
    if (this.started && !this.starting && age > 3.0) {
      this.retryOutput();
      return undefined;
    }
    return clock.time + age;
  }
  private retryOutput(): void {
    if (this.failed || this.closing || this.ending || this.signal.aborted || this.retryTimer)
      return;
    const output = this.output;
    this.output = undefined;
    this.opening = undefined;
    this.activePumpToken = undefined;
    this.pumping = undefined;
    this.started = false;
    this.primed = false;
    this.lastVolume = undefined;
    this.recoveringOutput = true;
    this.emit('unavailable');
    clearInterval(this.controlsTimer);
    this.disposing = output?.close() ?? this.disposing;
    this.wake();
    const pause = Math.min(10_000, 250 * 2 ** Math.min(5, this.outputFailures++));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.mapped(true);
    }, pause);
    this.retryTimer.unref();
    void this.disposing?.catch(() => this.fail());
  }
  private fail(): void {
    if (this.failed || this.closing) return;
    this.failed = true;
    this.emit('unavailable');
    clearInterval(this.controlsTimer);
    clearTimeout(this.retryTimer);
    this.queue.length = 0;
    this.queued = 0;
    this.wake();
    this.timing.finish();
    this.pipe?.resume();
    if (this.output) this.disposing = this.output.close();
  }
  async finish(): Promise<void> {
    this.ending = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.controlsTimer);
    await this.reading;
    await this.opening;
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
    clearTimeout(this.retryTimer);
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
