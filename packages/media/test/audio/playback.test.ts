/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { decodeVideoFrames } from '../../src/pipeline/video.js';
import { NativePcmOutput } from '../../src/audio/player/native.js';
import type { PlaybackAudioState } from '../../src/audio/output.js';

const binary = process.env.HAUS_AUDIO_OUTPUT_BIN;
describe.skipIf(!binary)('one-owner native audio/video playback', () => {
  const fixtures = new Map<boolean, Buffer>();
  beforeAll(async () => {
    const runtime = new MediaRuntime();
    for (const audio of [false, true]) {
      const child = runtime.spawn(
        'ffmpeg',
        [
          '-v',
          'error',
          '-nostdin',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=160x90:rate=30',
          ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100'] : []),
          '-t',
          '2',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-tune',
          'zerolatency',
          ...(audio ? ['-c:a', 'aac'] : []),
          '-f',
          'mpegts',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const bytes: Buffer[] = [],
        errors: Buffer[] = [];
      child.stdout?.on('data', (part: Buffer) => bytes.push(part));
      child.stderr?.on('data', (part: Buffer) => errors.push(part));
      expect((await once(child, 'close'))[0], Buffer.concat(errors).toString()).toBe(0);
      fixtures.set(audio, Buffer.concat(bytes));
    }
  });
  afterAll(() => fixtures.clear());

  it('presents live video while a cold audio device is still initializing', async () => {
    const server = createServer((_request, response) => response.end(fixtures.get(true)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture listener');
    const abort = new AbortController();
    let opening = false,
      pictures = 0;
    try {
      for await (const frame of decodeVideoFrames(new MediaRuntime(), {
        source: new URL(`http://127.0.0.1:${address.port}/fixture.ts`),
        signal: abort.signal,
        live: true,
        audio: {
          controls: () => ({ muted: false, volume: 0.25 }),
          output: async (runtime, signal, mode) => {
            opening = true;
            await delay(10000, undefined, { signal });
            return NativePcmOutput.open(runtime, signal, { testNull: true, ...mode });
          },
        },
      })) {
        expect(frame.width).toBe(160);
        expect(opening).toBe(true);
        pictures++;
        abort.abort();
        break;
      }
      expect(pictures).toBe(1);
    } finally {
      abort.abort();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  }, 3000);

  it.each(['audio', 'silent', 'no-device'] as const)(
    'plays %s with one source reader and an honest capability state',
    async (kind) => {
      let requests = 0,
        opened = 0,
        muted = false;
      const server = createServer((_request, response) => {
        requests++;
        response.writeHead(200, { 'content-type': 'video/mp2t' });
        response.end(fixtures.get(kind !== 'silent'));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No fixture listener');
      const abort = new AbortController();
      const statuses: PlaybackAudioState[] = [],
        telemetry: Readonly<Record<string, unknown>>[] = [];
      let player: NativePcmOutput | undefined;
      const errors: number[] = [],
        times: number[] = [];
      const runtime = new MediaRuntime({
        tools: { audio: kind === 'no-device' ? '/nonexistent/haus-audio-output-fixture' : binary },
      });
      let ffmpegStderr = '';
      const originalSpawn = runtime.spawn.bind(runtime);
      const trace = vi.spyOn(runtime, 'spawn').mockImplementation((tool, args, options) => {
        const child = originalSpawn(tool, args, options);
        if (tool === 'ffmpeg')
          child.stderr?.on('data', (bytes: Buffer) => {
            ffmpegStderr = (ffmpegStderr + bytes.toString()).slice(-131072);
          });
        return child;
      });
      try {
        for await (const frame of decodeVideoFrames(runtime, {
          source: new URL(`http://127.0.0.1:${address.port}/fixture.ts`),
          signal: abort.signal,
          audio: {
            controls: () => ({ muted, volume: 0.25 }),
            onState: (state) => statuses.push(state),
            output: async (media, signal, mode) => {
              opened++;
              player = await NativePcmOutput.open(media, signal, {
                ...mode,
                testNull: true,
                onTelemetry: (event) => telemetry.push(event),
              });
              return player;
            },
          },
        })) {
          expect([frame.width, frame.height]).toEqual([160, 90]);
          if (frame.time === undefined) throw new Error('Video lost its media timestamp');
          times.push(frame.time);
          if (player?.clock) errors.push(frame.time - player.clock.time);
          if (frame.time > 0.65) muted = true;
          if (kind === 'silent' && frame.time > 0.6) {
            expect(statuses).toContain('missing');
            break;
          }
        }
        expect(requests).toBe(1);
        expect(times.length).toBeGreaterThan(kind === 'silent' ? 15 : 45);
        expect(times.every((time, index) => index === 0 || time > times[index - 1])).toBe(true);
        if (kind === 'audio') {
          expect(statuses).toContain('available');
          expect(statuses).not.toContain('unavailable');
          expect(opened).toBe(1);
          expect(errors.length).toBeGreaterThan(30);
          expect(Math.max(...errors.map(Math.abs))).toBeLessThan(0.14);
          expect(
            telemetry.some(
              (event) =>
                typeof event.inputPeak === 'number' &&
                event.inputPeak > 0.01 &&
                event.outputPeak === 0,
            ),
          ).toBe(true);
          expect(
            telemetry.some(
              (event) => typeof event.outputPeak === 'number' && event.outputPeak > 0.01,
            ),
          ).toBe(true);
          expect(telemetry.some((event) => event.type === 'ended')).toBe(true);
        } else if (kind === 'silent') {
          expect(opened).toBe(0);
          expect(statuses).not.toContain('available');
        } else {
          expect(statuses).toContain('unavailable');
          expect(statuses).not.toContain('available');
        }
      } catch (error) {
        // This fixture contains only synthetic loopback media, never a real camera URL or credentials.
        await writeFile(
          fileURLToPath(
            new URL(
              `../../../../.cache/takeover-ffmpeg-${kind}-${Date.now()}.log`,
              import.meta.url,
            ),
          ),
          JSON.stringify({
            kind,
            pictures: times.length,
            lastVideo: times.at(-1),
            clock: player?.clock,
            lastTelemetry: telemetry.at(-1),
          }) +
            '\n' +
            ffmpegStderr,
          { mode: 0o600 },
        );
        throw error;
      } finally {
        trace.mockRestore();
        abort.abort();
        await player?.close();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
    15000,
  );
});
