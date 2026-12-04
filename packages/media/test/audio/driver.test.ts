/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const build = resolve('.cache/media-audio', `${process.platform}-${process.arch}`);
const binary = join(build, 'haus-media-output');

describe.runIf(process.platform === 'darwin')(
  'native driver-only execution (no audio devices)',
  () => {
    it('fails closed with unavailable IPC and rejects every conflicting capture/fallback mode', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'haus-driver-closed-'));
      try {
        const env = { ...process.env, HAUS_AUDIO_SHM_PATH: join(dir, 'missing') };
        const result = await run(binary, ['--capture-driver'], { env, timeout: 5000 }).then(
          () => {
            throw new Error('driver unexpectedly succeeded');
          },
          (error: unknown) => error,
        );
        expect(result).toMatchObject({ code: 3 });
        const output = String(Reflect.get(Object(result), 'stdout'));
        expect(output).toContain('shm_open_failed');
        expect(output).not.toMatch(/"type":"ready"|process_tap|coreaudio_capture/);
        for (const flag of [
          '--allow-mic-fallback',
          '--capture-system',
          '--capture-macos-hal',
          '--test-null',
          '--dsp-pipe',
        ]) {
          await expect(
            run(binary, ['--capture-driver', flag], { env, timeout: 1000 }),
          ).rejects.toMatchObject({ code: 2 });
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it.each([2048, 8192])(
      'delivers %i six-channel burst frames from a bounded private driver ring without arbitrary stale drops',
      async (expectedFrames) => {
        const dir = await mkdtemp(join(tmpdir(), 'haus-driver-pcm-'));
        const ringPath = join(dir, 'ring');
        const outputPath = join(dir, 'pcm');
        const producer = spawn(
          join(build, 'haus-media-hal-ipc-producer'),
          [ringPath, '48000', '6', String(expectedFrames), 'wait-consumer', 'burst'],
          { stdio: 'ignore' },
        );
        const exited = new Promise<number | null>((done, reject) => {
          producer.once('error', reject);
          producer.once('exit', done);
        });
        try {
          const { stdout } = await run(
            binary,
            [
              '--capture-driver',
              '--channels',
              '6',
              '--max-frames',
              String(expectedFrames),
              '--capture-out-file',
              outputPath,
            ],
            {
              env: { ...process.env, HAUS_AUDIO_SHM_PATH: ringPath },
              timeout: 5000,
            },
          );
          expect(await exited).toBe(0);
          const events: unknown[] = stdout
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line));
          expect(events).toContainEqual(
            expect.objectContaining({
              type: 'ready',
              backend: 'driver-ipc',
              ipcAbiVersion: 3,
              sampleRate: 48000,
              channels: 6,
              sampleFormat: 'float32le',
            }),
          );
          const bytes = await readFile(outputPath);
          let frames = 0;
          for (let offset = 0; offset < bytes.length;) {
            const size = bytes.readUInt32LE(offset);
            expect((size - 8) % 24).toBe(0);
            for (let i = offset + 12; i < offset + 4 + size; i += 24) {
              expect(bytes.readFloatLE(i + 20)).toBeCloseTo(0.3, 6);
            }
            frames += (size - 8) / 24;
            offset += 4 + size;
          }
          expect(frames).toBe(expectedFrames);
        } finally {
          producer.kill();
          await exited;
          await rm(dir, { recursive: true, force: true });
        }
      },
    );
  },
);
