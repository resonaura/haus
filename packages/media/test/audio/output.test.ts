/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, it } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { videoOutputArgs } from '../../src/pipeline/output.js';
import { VideoBitmapReader } from '../../src/pipeline/bitmap.js';

it.each([true, false])(
  'decodes optional audio=%s without a second source reader or sacrificing video',
  async (audio) => {
    const directory = await mkdtemp(join(tmpdir(), 'haus-av-output-'));
    const runtime = new MediaRuntime();
    try {
      const path = join(directory, 'input.ts');
      const encoder = runtime.spawn(
        'ffmpeg',
        [
          '-v',
          'error',
          '-nostdin',
          '-f',
          'lavfi',
          '-i',
          'testsrc2=size=32x24:rate=10',
          ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'] : []),
          '-t',
          '0.4',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          ...(audio ? ['-c:a', 'aac'] : []),
          '-f',
          'mpegts',
          path,
        ],
        { stdio: 'ignore' },
      );
      expect((await once(encoder, 'close'))[0]).toBe(0);
      const decoder = runtime.spawn(
        'ffmpeg',
        ['-hide_banner', '-nostdin', '-i', path, ...videoOutputArgs({ audio: true })],
        { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] },
      );
      const frames: Buffer[] = [],
        samples: Buffer[] = [],
        log: Buffer[] = [];
      decoder.stdout?.on('data', (chunk: Buffer) => frames.push(chunk));
      decoder.stderr?.on('data', (chunk: Buffer) => log.push(chunk));
      const pcm = decoder.stdio[3];
      expect(pcm).toBeInstanceOf(Readable);
      if (!(pcm instanceof Readable)) throw new Error('No PCM fixture pipe');
      pcm.on('data', (chunk: Buffer) => samples.push(chunk));
      const [exit] = await once(decoder, 'close');
      expect(exit, Buffer.concat(log).toString()).toBe(0);
      const reader = new VideoBitmapReader();
      const pictures = [...reader.read(Buffer.concat(frames))];
      reader.finish();
      expect(pictures).toHaveLength(4);
      expect(pictures.every((frame) => frame.width === 32 && frame.height === 24)).toBe(true);
      const bytes = Buffer.concat(samples);
      expect(bytes.length % 8).toBe(0);
      if (audio) {
        expect(bytes.length).toBeGreaterThan(48000 * 0.3 * 8);
        let peak = 0;
        for (let offset = 0; offset < bytes.length; offset += 4)
          peak = Math.max(peak, Math.abs(bytes.readFloatLE(offset)));
        expect(peak).toBeGreaterThan(0.01);
      } else expect(bytes.length).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  15000,
);
