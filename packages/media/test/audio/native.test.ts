/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { NativePcmOutput } from '../../src/audio/player/native.js';

const binary = process.env.HAUS_AUDIO_OUTPUT_BIN;
describe.skipIf(!binary)(
  'native PCM output protocol with the explicit silent device backend',
  () => {
    it('advances its device clock, keeps a bounded queue and mutes independently of queued PCM', async () => {
      const abort = new AbortController();
      const telemetry: Readonly<Record<string, unknown>>[] = [];
      const player = await NativePcmOutput.open(
        new MediaRuntime({ tools: { audio: binary } }),
        abort.signal,
        { testNull: true, onTelemetry: (event) => telemetry.push(event) },
      );
      const pcm = Buffer.alloc(4800 * 8);
      for (let at = 0; at < pcm.length; at += 4) pcm.writeFloatLE(0.5, at);
      const until = async (predicate: () => boolean) => {
        const deadline = performance.now() + 2000;
        while (!predicate()) {
          if (performance.now() > deadline) throw new Error('Audio device fixture did not settle');
          await delay(5);
        }
      };
      try {
        player.volume(0.25);
        await player.write({ time: 36000.15, samples: pcm });
        await player.start(36000);
        const writing = (async () => {
          for (let i = 1; i < 12; i++)
            await player.write({ time: 36000.15 + i * 0.1, samples: pcm });
        })();
        await until(() =>
          telemetry.some(
            (event) => typeof event.outputPeak === 'number' && event.outputPeak > 0.12,
          ),
        );
        expect(player.clock?.time).toBeGreaterThan(36000);
        expect(
          telemetry.some(
            (event) =>
              typeof event.time === 'number' &&
              event.time > 36000 &&
              event.time < 36000.1 &&
              event.outputPeak === 0,
          ),
        ).toBe(true);
        expect(
          telemetry.some((event) => typeof event.time === 'number' && event.time % 1 > 0),
        ).toBe(true);
        const muteAt = performance.now(),
          cursor = telemetry.length;
        player.volume(0);
        await until(() =>
          telemetry
            .slice(cursor)
            .some((event) => event.inputPeak === 0.5 && event.outputPeak === 0),
        );
        expect(performance.now() - muteAt).toBeLessThan(120);
        await writing;
        await player.end();
        expect(telemetry.some((event) => event.type === 'ended')).toBe(true);
        expect(
          telemetry.every((event) => typeof event.queued !== 'number' || event.queued <= 12000),
        ).toBe(true);
      } finally {
        await player.close();
      }
    }, 10000);

    it('cancels initialization and rejects a missing executable without hanging', async () => {
      const abort = new AbortController();
      const opening = NativePcmOutput.open(
        new MediaRuntime({ tools: { audio: binary } }),
        abort.signal,
        { testNull: true },
      );
      abort.abort(new Error('fixture cancelled'));
      await expect(opening).rejects.toThrow();
      await expect(
        NativePcmOutput.open(
          new MediaRuntime({ tools: { audio: '/nonexistent/haus-audio-output-fixture' } }),
          new AbortController().signal,
        ),
      ).rejects.toThrow();
    }, 5000);
  },
);
