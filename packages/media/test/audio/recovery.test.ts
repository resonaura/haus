/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { decodeVideoFrames } from '../../src/pipeline/video.js';
import {
  openAudioOutput,
  type PcmOutput,
  type PlaybackAudioOptions,
  type PlaybackAudioState,
} from '../../src/audio/output.js';

let clip: Buffer;
beforeAll(async () => {
  const encoder = new MediaRuntime().spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=16000',
      '-t',
      '6',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-c:a',
      'aac',
      '-ac',
      '1',
      '-f',
      'mpegts',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const chunks: Buffer[] = [];
  encoder.stdout?.on('data', (bytes: Buffer) => chunks.push(bytes));
  expect((await once(encoder, 'close'))[0]).toBe(0);
  clip = Buffer.concat(chunks);
});

async function fixture(audio: PlaybackAudioOptions) {
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end(clip);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No recovery fixture listener');
  const abort = new AbortController();
  const frames = decodeVideoFrames(new MediaRuntime(), {
    source: new URL(`http://127.0.0.1:${address.port}/live.ts`),
    live: true,
    signal: abort.signal,
    audio,
  });
  return {
    frames,
    abort,
    requests: () => requests,
    async close() {
      abort.abort();
      await frames.return(undefined);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe.skipIf(!process.env.HAUS_AUDIO_OUTPUT_BIN)('camera audio output recovery', () => {
  it(
    'keeps live pictures moving while the output start acknowledgement is delayed',
    { timeout: 5000 },
    async () => {
      let pictures = 0,
        elapsed = Infinity,
        openedAt = 0;
      const source = await fixture({
        controls: () => ({ muted: true, volume: 1 }),
        output: async (runtime, signal, mode) => {
          const player = await openAudioOutput(runtime, signal, { synthetic: true, ...mode });
          return {
            get clock() {
              return player.clock;
            },
            closed: player.closed,
            volume: (value) => player.volume(value),
            write: (frame) => player.write(frame),
            async start(time) {
              await player.start(time);
              await delay(1000, undefined, { signal });
            },
            end: () => player.end(),
            close: () => player.close(),
          };
        },
      });
      try {
        for await (const _frame of source.frames) {
          if (!pictures++) openedAt = performance.now();
          if (pictures === 8) {
            elapsed = performance.now() - openedAt;
            source.abort.abort();
            break;
          }
        }
        expect(pictures).toBe(8);
        expect(elapsed).toBeLessThan(600);
      } finally {
        await source.close();
      }
    },
  );

  it(
    'restores a temporarily missing device without restarting mono 16 kHz AAC decoding or video',
    { timeout: 15000 },
    async () => {
      const states: PlaybackAudioState[] = [],
        outputPeaks: number[] = [];
      const operations: { operation: string; time?: number; bytes?: number }[] = [];
      let lastClock: unknown;
      let lastVideo: number | undefined;
      let attempts = 0,
        frames = 0;
      const source = await fixture({
        controls: () => ({ muted: false, volume: 1 }),
        onState: (state) => states.push(state),
        output: async (runtime, signal, mode) => {
          operations.push({ operation: 'open' });
          if (++attempts === 1) throw new Error('Fixture device temporarily missing');
          const player = await openAudioOutput(runtime, signal, {
            ...mode,
            synthetic: true,
            onTelemetry: (data) => {
              if (typeof data.outputPeak === 'number') outputPeaks.push(data.outputPeak);
              if (data.type === 'clock') lastClock = data;
            },
          });
          return {
            get clock() {
              return player.clock;
            },
            closed: player.closed,
            volume: (value) => player.volume(value),
            async write(frame) {
              operations.push({
                operation: 'write',
                time: frame.time,
                bytes: frame.samples.byteLength,
              });
              await player.write(frame);
            },
            async start(time) {
              operations.push({ operation: 'start', time });
              await player.start(time);
            },
            end: () => player.end(),
            close: () => player.close(),
          };
        },
      });
      try {
        for await (const frame of source.frames) {
          frames++;
          lastVideo = frame.time;
        }
        expect(attempts).toBe(2);
        expect(states).toContain('unavailable');
        expect(states.at(-1)).toBe('available');
        expect(frames).toBeGreaterThanOrEqual(165);
        expect(source.requests()).toBe(1);
        expect(outputPeaks.some((peak) => peak > 0.005)).toBe(true);
      } catch (error) {
        throw new Error(
          `Audio recovery fixture failed: ${JSON.stringify({ attempts, frames, lastVideo, states, lastClock, first: operations.slice(0, 6), last: operations.slice(-6) })}`,
          { cause: error },
        );
      } finally {
        await source.close();
      }
    },
  );

  it(
    'recovers a lost output, reapplies volume and never overlaps two device owners',
    { timeout: 15000 },
    async () => {
      const players: PcmOutput[] = [],
        peaks: number[][] = [];
      let active = 0,
        maximum = 0,
        failed = false,
        frames = 0;
      let lastVideo: number | undefined, lastClock: unknown;
      const source = await fixture({
        controls: () => ({ muted: false, volume: 1 }),
        output: async (runtime, signal, mode) => {
          const index = players.length;
          peaks[index] = [];
          const output = await openAudioOutput(runtime, signal, {
            ...mode,
            synthetic: true,
            onTelemetry: (data) => {
              if (data.type === 'clock') lastClock = data;
              if (typeof data.outputPeak === 'number') peaks[index]?.push(data.outputPeak);
            },
          });
          players.push(output);
          active++;
          maximum = Math.max(maximum, active);
          void output.closed.then(() => {
            active--;
          });
          return output;
        },
      });
      try {
        for await (const frame of source.frames) {
          frames++;
          lastVideo = frame.time;
          if (!failed && (frame.time ?? 0) >= 0.3 && players[0]?.clock) {
            failed = true;
            await players[0].close();
          }
        }
        expect(failed).toBe(true);
        expect(players).toHaveLength(2);
        expect(maximum).toBe(1);
        expect(frames).toBeGreaterThanOrEqual(165);
        expect(source.requests()).toBe(1);
        expect(peaks[1]?.some((peak) => peak > 0.005)).toBe(true);
      } catch (error) {
        throw new Error(
          `Lost output fixture: ${JSON.stringify({ active, maximum, failed, frames, lastVideo, lastClock })}`,
          { cause: error },
        );
      } finally {
        await source.close();
      }
      expect(active).toBe(0);
    },
  );

  it(
    'recovers a device failure reported by its volume control before process closure',
    { timeout: 15000 },
    async () => {
      let attempts = 0,
        broken = false;
      const states: PlaybackAudioState[] = [],
        restoredPeaks: number[] = [];
      const source = await fixture({
        controls: () => ({ muted: false, volume: broken ? 0.5 : 1 }),
        onState: (state) => states.push(state),
        output: async (runtime, signal, mode) => {
          const first = ++attempts === 1;
          const player = await openAudioOutput(runtime, signal, {
            ...mode,
            synthetic: true,
            onTelemetry: (data) => {
              if (!first && typeof data.outputPeak === 'number')
                restoredPeaks.push(data.outputPeak);
            },
          });
          return {
            get clock() {
              return player.clock;
            },
            closed: player.closed,
            volume(value) {
              if (first && broken)
                throw new Error('Fixture output disconnected during volume update');
              player.volume(value);
            },
            write: (frame) => player.write(frame),
            start: (time) => player.start(time),
            end: () => player.end(),
            close: () => player.close(),
          };
        },
      });
      try {
        for await (const frame of source.frames) {
          if ((frame.time ?? 0) >= 0.3) broken = true;
        }
        expect(attempts).toBe(2);
        expect(states).toContain('unavailable');
        expect(states.at(-1)).toBe('available');
        expect(restoredPeaks.some((peak) => peak > 0.005)).toBe(true);
        expect(source.requests()).toBe(1);
      } finally {
        await source.close();
      }
    },
  );

  it('cancels retry timers when the camera view closes', async () => {
    let attempts = 0;
    const source = await fixture({
      controls: () => ({ muted: true, volume: 1 }),
      output: async () => {
        attempts++;
        throw new Error('Fixture unavailable output');
      },
    });
    try {
      await source.frames.next();
      source.abort.abort();
      await source.frames.return(undefined);
      const closedAt = attempts;
      await delay(650);
      expect(attempts).toBe(closedAt);
    } finally {
      await source.close();
    }
  });
});

it.skipIf(process.platform !== 'darwin' || process.env.HAUS_TEST_COREAUDIO !== '1')(
  'plays mono 16 kHz camera AAC through real CoreAudio with muted output',
  { timeout: 15000 },
  async () => {
    const states: PlaybackAudioState[] = [],
      clocks: number[] = [],
      peaks: number[] = [];
    const source = await fixture({
      controls: () => ({ muted: true, volume: 1 }),
      onState: (state) => states.push(state),
      output: (runtime, signal, mode) =>
        openAudioOutput(runtime, signal, {
          ...mode,
          onTelemetry: (data) => {
            if (data.type === 'clock' && typeof data.time === 'number') clocks.push(data.time);
            if (typeof data.outputPeak === 'number') peaks.push(data.outputPeak);
          },
        }),
    });
    try {
      for await (const _frame of source.frames) {
        /* Drain every presented picture. */
      }
      expect(states).toContain('available');
      expect(states).not.toContain('unavailable');
      expect(clocks.length).toBeGreaterThan(15);
      expect(peaks.length).toBeGreaterThan(15);
      expect(peaks.every((peak) => peak === 0)).toBe(true);
    } finally {
      await source.close();
    }
  },
);
