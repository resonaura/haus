/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { Readable } from 'node:stream';
import type { PcmFrame } from '../output.js';

interface Packet {
  readonly time: number;
  readonly frames: number;
}

/** Extract only sample counts and timestamps; diagnostics, URLs and source metadata stay private. */
export class AudioTimestamps {
  private text = '';
  private readonly packets = new Map<number, Packet>();
  private waiting?: { index: number; resolve: (packet: Packet | undefined) => void };
  private ended = false;
  private mapping = false;
  private mappedAudio = false;
  private missing = false;
  private lastEndTime = 0;
  private consumed = 0;
  constructor(private readonly onMapping: (present: boolean) => void) {}

  read(bytes: Buffer): void {
    this.text += bytes.toString('utf8');
    for (;;) {
      const end = this.text.indexOf('\n');
      if (end < 0) break;
      const line = this.text.slice(0, end);
      this.text = this.text.slice(end + 1);
      if (line.includes('Stream mapping:')) this.mapping = true;
      if (this.mapping && /^\s*Stream #\d+:\d+.*->.*\bpcm_f32le\b/.test(line)) this.present();
      if (this.mapping && /^Output #\d+, tee,/.test(line) && !this.mappedAudio && !this.missing) {
        this.missing = true;
        this.onMapping(false);
      }
      for (const match of line.matchAll(
        /\[(?:Parsed_)?ashowinfo(?:_|\s)[^\]]*\].*?\bn:\s*(\d+).*?\bpts_time:\s*(\S+).*?\brate:\s*(\d+).*?\bnb_samples:\s*(\d+)/g,
      )) {
        const index = Number(match[1]),
          rawTime = match[2] ?? '',
          rate = Number(match[3]),
          frames = Number(match[4]);
        const numericTime = Number(rawTime);
        const synthetic = /^(?:n\/a|nan)$/i.test(rawTime);
        const time = Number.isFinite(numericTime)
          ? numericTime
          : synthetic
            ? this.lastEndTime
            : NaN;
        if (
          !Number.isSafeInteger(index) ||
          !Number.isFinite(time) ||
          rate !== 48000 ||
          !Number.isInteger(frames) ||
          frames < 1 ||
          frames > 65536
        )
          throw new Error('Invalid decoded audio timing.');
        this.lastEndTime = time + frames / rate;
        if (index < this.consumed) continue;
        this.present();
        const packet = { time, frames };
        if (this.waiting?.index === index) {
          this.consumed = Math.max(this.consumed, index + 1);
          this.waiting.resolve(packet);
          this.waiting = undefined;
        } else {
          if (this.packets.size >= 128) throw new Error('Audio timing exceeded its buffer.');
          this.packets.set(index, packet);
        }
      }
    }
    if (this.text.length > 8192) this.text = '';
  }
  private present(): void {
    if (!this.mappedAudio) {
      this.mappedAudio = true;
      this.onMapping(true);
    }
  }
  take(index: number): Promise<Packet | undefined> {
    const packet = this.packets.get(index);
    if (packet) {
      this.consumed = Math.max(this.consumed, index + 1);
      this.packets.delete(index);
      return Promise.resolve(packet);
    }
    if (this.ended) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.waiting = { index, resolve };
    });
  }
  finish(): void {
    this.ended = true;
    this.waiting?.resolve(undefined);
    this.waiting = undefined;
  }
}

/** Pipe chunk boundaries are unrelated to decoded audio packet boundaries. */
export async function* readPcm(pipe: Readable, timing: AudioTimestamps): AsyncGenerator<PcmFrame> {
  let index = 0,
    filled = 0;
  let packet: Packet | undefined, samples: Buffer | undefined;
  for await (const value of pipe) {
    const bytes: unknown = value;
    if (!Buffer.isBuffer(bytes)) throw new Error('Invalid decoded audio.');
    let offset = 0;
    while (offset < bytes.byteLength) {
      if (!packet || !samples) {
        packet = await timing.take(index++);
        if (!packet) throw new Error('The decoder did not report audio timing.');
        samples = Buffer.allocUnsafe(packet.frames * 8);
      }
      const copied = bytes.copy(samples, filled, offset, offset + samples.length - filled);
      offset += copied;
      filled += copied;
      if (filled !== samples.length) continue;
      for (let at = 0; at < samples.length; at += 4800 * 8)
        yield {
          time: packet.time + at / (48000 * 8),
          samples: samples.subarray(at, Math.min(samples.length, at + 4800 * 8)),
        };
      packet = undefined;
      samples = undefined;
      filled = 0;
    }
  }
  if (filled) throw new Error('Truncated decoded audio.');
}

/** The resampler fills timestamp gaps: PCM sample count is the clock, independent of logs. */
export async function* readContinuousPcm(pipe: Readable): AsyncGenerator<PcmFrame> {
  const packetFrames = 960,
    sampleBytes = 8,
    rate = 48000;
  let samples = Buffer.allocUnsafe(packetFrames * sampleBytes);
  let filled = 0,
    consumed = 0;
  for await (const value of pipe) {
    const bytes: unknown = value;
    if (!Buffer.isBuffer(bytes)) throw new Error('Invalid decoded audio.');
    let offset = 0;
    while (offset < bytes.byteLength) {
      const copied = bytes.copy(samples, filled, offset, offset + samples.length - filled);
      filled += copied;
      offset += copied;
      if (filled !== samples.length) continue;
      yield { time: consumed / rate, samples };
      consumed += packetFrames;
      samples = Buffer.allocUnsafe(packetFrames * sampleBytes);
      filled = 0;
    }
  }
  if (filled % sampleBytes) throw new Error('Truncated decoded audio.');
  if (filled) yield { time: consumed / rate, samples: samples.subarray(0, filled) };
}
