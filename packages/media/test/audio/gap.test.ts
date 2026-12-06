/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';
import { expect, it } from 'vitest';
import { NativeDspPipeProcessor } from '../../src/graph/native-pipe.js';
import { NativePcmOutput } from '../../src/audio/player/native.js';
import { MediaRuntime } from '../../src/pipeline/tools.js';

it('ramps from muted startup when a smooth gain command follows an instant mute', async () => {
  const binaryPath = fileURLToPath(
    new URL(
      `../../../../.cache/media-audio/${process.platform}-${process.arch}/haus-media-output`,
      import.meta.url,
    ),
  );
  const processor = await NativeDspPipeProcessor.start({
    binaryPath,
    inChannels: 2,
    outChannels: 2,
  });
  try {
    processor.setVolume(0, true);
    processor.setVolume(0.02, false);
    const output = await processor.processBlock(new Float32Array(1920).fill(0.5), 0);
    expect(output[0]).toBeGreaterThan(0);
    expect(output[0]).toBeLessThan(0.001);
    expect(output.at(-1)).toBeGreaterThan(0.007);
    expect(output.at(-1)).toBeLessThan(0.01);
    for (let i = 2; i < output.length; i += 2) expect(output[i]).toBeGreaterThan(output[i - 2]!);
    const target = 10 ** (-37.5 / 20);
    processor.setVolume(target, false);
    const settled = await processor.processBlock(new Float32Array(48000 * 2).fill(0.5), 0.02);
    expect(Math.abs((settled.at(-1) ?? 0) - 0.5 * target)).toBeLessThan(1e-9);
    processor.setVolume(0, true);
    const muted = await processor.processBlock(new Float32Array(1920).fill(0.5), 1.02);
    expect(muted.every((sample) => sample === 0)).toBe(true);
  } finally {
    await processor.close();
  }
});

it('resumes the production output callback after a source underrun without discarding all subsequent PCM', async () => {
  const binary = fileURLToPath(
    new URL(
      `../../../../.cache/media-audio/${process.platform}-${process.arch}/haus-media-output`,
      import.meta.url,
    ),
  );
  const child = spawn(binary, ['--test-null'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  const pcm = child.stdio[3];
  if (!(pcm instanceof Writable) || !child.stdin || !child.stdout)
    throw new Error('missing_fixture_pipes');
  const events: Record<string, unknown>[] = [];
  let pending = '';
  child.stdout.on('data', (bytes: Buffer) => {
    pending += bytes.toString();
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === 'object') events.push(value as Record<string, unknown>);
    }
  });
  const exited = new Promise((done) => child.once('close', done));
  const packet = (time: number) => {
    const result = Buffer.alloc(12 + 960 * 8);
    result.writeUInt32LE(result.length - 4, 0);
    result.writeDoubleLE(time, 4);
    for (let i = 12; i < result.length; i += 4) result.writeFloatLE(0.125, i);
    return result;
  };
  try {
    await expect.poll(() => events.some((e) => e.type === 'ready')).toBe(true);
    pcm.write(packet(0));
    const start = Buffer.alloc(9);
    start[0] = 2;
    child.stdin.write(start);
    await expect.poll(() => events.some((e) => e.renderedFrames === 960)).toBe(true);
    await new Promise((done) => setTimeout(done, 150));
    pcm.end(packet(0.02));
    await expect.poll(() => events.find((e) => e.type === 'ended')).toBeDefined();
    const ended = events.find((e) => e.type === 'ended');
    expect(ended?.renderedFrames).toBe(1920);
    expect(ended?.droppedStale).toBe(0);
    expect(Number(ended?.underruns)).toBeGreaterThan(0);
  } finally {
    pcm.end();
    child.stdin.end();
    await exited;
  }
});

it('keeps live audio/video time advancing during an underrun and plays fresh PCM after it', async () => {
  const binary = fileURLToPath(
    new URL(
      `../../../../.cache/media-audio/${process.platform}-${process.arch}/haus-media-output`,
      import.meta.url,
    ),
  );
  const events: Readonly<Record<string, unknown>>[] = [];
  const output = await NativePcmOutput.open(
    new MediaRuntime({ tools: { audio: binary } }),
    new AbortController().signal,
    { testNull: true, live: true, onTelemetry: (event) => events.push(event) },
  );
  try {
    const samples = new Uint8Array(new Float32Array(960 * 2).fill(0.125).buffer);
    await output.write({ time: 0, samples });
    await output.start(0);
    await expect.poll(() => output.clock?.time ?? 0).toBeGreaterThan(0.15);
    await output.write({ time: (output.clock?.time ?? 0) + 0.05, samples });
    await output.end();
    const ended = events.find((event) => event.type === 'ended');
    expect(ended?.renderedFrames).toBe(1920);
    expect(ended?.droppedStale).toBe(0);
    expect(Number(ended?.underruns)).toBeGreaterThan(0);
  } finally {
    await output.close();
  }
});
