/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { spawn } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { MediaRuntime } from '../../src/pipeline/tools.js';
import { captureMicrophone } from '../../src/audio/capture.js';
import { spawnFixture } from '../support/process.js';

it(
  'encodes a synthetic source to real Opus/WebM, meters it and reaps the process on cancellation',
  { timeout: 15000 },
  async () => {
    const children: ReturnType<typeof spawn>[] = [];
    const runtime = new MediaRuntime({
      spawnProcess: spawnFixture((file, args, options) => {
        const child = spawn(file, args, options ?? {});
        children.push(child);
        return child;
      }),
    });
    const abort = new AbortController(),
      levels: number[] = [],
      chunks: Uint8Array[] = [];
    let bytes = 0;
    await expect(
      (async () => {
        for await (const chunk of captureMicrophone(runtime, {
          signal: abort.signal,
          synthetic: true,
          onLevel: (value) => levels.push(value),
        })) {
          chunks.push(chunk);
          bytes += chunk.length;
          expect(chunk.length).toBeLessThanOrEqual(64000);
          if (bytes > 1500) abort.abort(new Error('Fixture cancelled.'));
        }
      })(),
    ).rejects.toThrow('Fixture cancelled.');
    expect(Buffer.concat(chunks).subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    expect(levels.some((level) => level > 0 && level <= 1)).toBe(true);
    expect(children).toHaveLength(1);
    expect(children[0].exitCode !== null || children[0].signalCode !== null).toBe(true);
  },
);

it('rejects unsupported or cancelled requests without opening a device', async () => {
  const spawnProcess = vi.fn();
  const runtime = new MediaRuntime({ spawnProcess });
  await expect(
    captureMicrophone(runtime, { signal: new AbortController().signal, platform: 'win32' }).next(),
  ).rejects.toThrow('unavailable');
  const abort = new AbortController();
  abort.abort(new Error('Cancelled.'));
  await expect(captureMicrophone(runtime, { signal: abort.signal }).next()).rejects.toThrow(
    'Cancelled',
  );
  expect(spawnProcess).not.toHaveBeenCalled();
});
