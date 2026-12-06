/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { AudioTimestamps, readPcm, readContinuousPcm } from '../../src/audio/player/timing.js';
import { VideoTimestamps } from '../../src/pipeline/timestamps.js';

const info = (index: number, time: number, frames: number, rate = 48000) =>
  `[Parsed_ashowinfo_2 @ fixture] n:${index} pts:0 pts_time:${time} fmt:flt channels:2 chlayout:stereo rate:${rate} nb_samples:${frames}\n`;

describe('separate PCM and picture timing', () => {
  it('clocks continuous stereo PCM without waiting for diagnostic records and rejects partial samples', async () => {
    const pcm = Buffer.alloc((960 * 2 + 17) * 8);
    for (let index = 0; index < pcm.length; index++) pcm[index] = index % 251;
    const frames = [];
    for await (const frame of readContinuousPcm(
      Readable.from([pcm.subarray(0, 19), pcm.subarray(19, 13001), pcm.subarray(13001)]),
    ))
      frames.push(frame);
    expect(frames.map((frame) => frame.time)).toEqual([0, 0.02, 0.04]);
    expect(Buffer.concat(frames.map((frame) => frame.samples))).toEqual(pcm);
    await expect(
      (async () => {
        for await (const _frame of readContinuousPcm(Readable.from([Buffer.alloc(15)]))) {
          /* Drain to validate EOF. */
        }
      })(),
    ).rejects.toThrow('Truncated decoded audio');
  });
  it('does not deadlock a picture whose missing timestamp has already been overtaken in the diagnostic buffer', async () => {
    const video = new VideoTimestamps();
    const controller = new AbortController();
    video.read(Buffer.from('[Parsed_showinfo_0 @ fixture] n: 1 pts:1 pts_time:0.05\n'));
    const missing = video.take(0, controller.signal);
    try {
      const result = await Promise.race([missing, delay(100).then(() => 'blocked')]);
      expect(result).not.toBe('blocked');
      expect(Number.isNaN(result)).toBe(true);
      await expect(video.take(1, controller.signal)).resolves.toBe(0.05);
    } finally {
      controller.abort();
      await missing.catch(() => undefined);
    }
  });
  it('retains every diagnostic record when concurrent FFmpeg logs share a line', async () => {
    const video = new VideoTimestamps(),
      audio = new AudioTimestamps(() => undefined);
    const line =
      [0, 1, 2]
        .map(
          (index) =>
            `[Parsed_showinfo_0 @ fixture] n: ${index} pts:0 pts_time:${index / 30} ` +
            info(index, index / 30, 1024).trim(),
        )
        .join(' ') + '\n';
    video.read(Buffer.from(line));
    audio.read(Buffer.from(line));
    video.finish();
    audio.finish();
    for (let index = 0; index < 3; index++) {
      await expect(video.take(index, new AbortController().signal)).resolves.toBe(index / 30);
      await expect(audio.take(index)).resolves.toEqual({ time: index / 30, frames: 1024 });
    }
  });
  it('never treats an audio packet as the timestamp of a picture', async () => {
    const timing = new VideoTimestamps();
    const first = timing.take(0, new AbortController().signal);
    timing.read(Buffer.from(info(0, 0.25, 1024)));
    timing.read(Buffer.from('[Parsed_showinfo_0 @ fixture] n: 0 pts:0 pts_time:0.5\n'));
    await expect(first).resolves.toBe(0.5);
  });

  it('never reads picture metadata as PCM timing in interleaved diagnostics', async () => {
    const timing = new AudioTimestamps(() => undefined);
    timing.read(
      Buffer.from('[Parsed_showinfo_0 @ fixture] n: 17 pts:0 pts_time:9.5 ' + info(0, 0.25, 1024)),
    );
    timing.finish();
    await expect(timing.take(0)).resolves.toEqual({ time: 0.25, frames: 1024 });
  });

  it('reassembles PCM independently of pipe and diagnostic chunk boundaries', async () => {
    const mapping: boolean[] = [];
    const timing = new AudioTimestamps((present) => mapping.push(present));
    const text = info(0, 0.1, 2) + info(1, 0.1 + 2 / 48000, 3);
    timing.read(Buffer.from(text.slice(0, 35)));
    timing.read(Buffer.from(text.slice(35)));
    timing.finish();
    const samples = Buffer.alloc(40);
    for (let at = 0; at < samples.length; at++) samples[at] = at;
    const frames = [];
    for await (const frame of readPcm(
      Readable.from([samples.subarray(0, 5), samples.subarray(5, 21), samples.subarray(21)]),
      timing,
    ))
      frames.push(frame);
    expect(mapping).toEqual([true]);
    expect(frames.map((frame) => frame.time)).toEqual([0.1, 0.1 + 2 / 48000]);
    expect(Buffer.concat(frames.map((frame) => frame.samples))).toEqual(samples);
  });

  it('reports an absent track at output mapping instead of waiting for EOF', () => {
    const mapping: boolean[] = [];
    const timing = new AudioTimestamps((present) => mapping.push(present));
    timing.read(
      Buffer.from(
        'Stream mapping:\n  Stream #0:0 -> #0:0 (h264 -> bmp)\nOutput #0, tee, to fixture\n',
      ),
    );
    expect(mapping).toEqual([false]);
  });

  it.each([info(0, 0, 65537), info(0, 0, 1, 44100)])(
    'rejects invalid PCM metadata bounds',
    (line) => {
      const timing = new AudioTimestamps(() => undefined);
      expect(() => timing.read(Buffer.from(line))).toThrow('Invalid decoded audio timing');
    },
  );

  it('rejects truncated samples instead of playing a partial packet', async () => {
    const timing = new AudioTimestamps(() => undefined);
    timing.read(Buffer.from(info(0, 0, 2)));
    timing.finish();
    await expect(
      (async () => {
        for await (const frame of readPcm(Readable.from([Buffer.alloc(15)]), timing)) {
          throw new Error(`Unexpected partial frame at ${frame.time}`);
        }
      })(),
    ).rejects.toThrow('Truncated decoded audio');
  });

  it('handles N/A timestamps and skipped diagnostic indices without deadlocking', async () => {
    const video = new VideoTimestamps();
    const audio = new AudioTimestamps(() => undefined);
    video.read(
      Buffer.from(
        '[Parsed_showinfo_0 @ fixture] n: 0 pts:N/A pts_time:N/A\n' +
          '[Parsed_showinfo_0 @ fixture] n: 2 pts:2 pts_time:0.066\n',
      ),
    );
    audio.read(
      Buffer.from(
        '[Parsed_ashowinfo_2 @ fixture] n:0 pts:N/A pts_time:N/A fmt:flt channels:2 chlayout:stereo rate:48000 nb_samples:1024\n',
      ),
    );
    const v0 = await video.take(0, new AbortController().signal);
    expect(Number.isNaN(v0)).toBe(true);
    const v1Pending = video.take(1, new AbortController().signal);
    video.read(Buffer.from('[Parsed_showinfo_0 @ fixture] n: 3 pts:3 pts_time:0.1\n'));
    expect(Number.isNaN(await v1Pending)).toBe(true);
    expect(await video.take(2, new AbortController().signal)).toBe(0.066);
    expect(await video.take(3, new AbortController().signal)).toBe(0.1);
    expect(await audio.take(0)).toEqual({ time: 0, frames: 1024 });
  });
});
