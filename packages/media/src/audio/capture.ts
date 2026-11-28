/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { MediaRuntime } from '../pipeline/tools.js';

export interface MicrophoneCaptureOptions {
  readonly signal: AbortSignal;
  readonly platform?: NodeJS.Platform;
  readonly onLevel?: (level: number) => void;
  /** Isolated verification only; no physical capture device is opened. */
  readonly synthetic?: boolean;
}

/** Bounded, backpressured Opus/WebM capture for native clients without WebRTC. */
export async function* captureMicrophone(
  runtime: MediaRuntime,
  { signal, platform = process.platform, onLevel, synthetic = false }: MicrophoneCaptureOptions,
): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted();
  const input = synthetic
    ? ['-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000']
    : platform === 'darwin'
      ? ['-f', 'avfoundation', '-i', ':default']
      : platform === 'linux'
        ? ['-f', 'pulse', '-i', 'default']
        : undefined;
  if (!input) throw new Error('Native microphone capture is unavailable on this platform.');
  const child = runtime.spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      ...input,
      '-t',
      '54',
      '-vn',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-af',
      'highpass=f=100,lowpass=f=8000',
      '-c:a',
      'libopus',
      '-application',
      'voip',
      '-b:a',
      '32k',
      '-frame_duration',
      '20',
      '-f',
      'webm',
      '-cluster_time_limit',
      '100',
      '-flush_packets',
      '1',
      'pipe:1',
      '-t',
      '54',
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-f',
      's16le',
      'pipe:3',
    ],
    { stdio: ['ignore', 'pipe', 'ignore', 'pipe'] },
  );
  const completion = new Promise<boolean>((resolve) => {
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
  const kill = () => {
    child.kill('SIGKILL');
  };
  signal.addEventListener('abort', kill, { once: true });
  process.once('exit', kill);
  let odd: number | undefined;
  child.stdio[3]?.on('data', (chunk: Buffer) => {
    let sum = 0,
      count = 0,
      index = 0;
    if (odd !== undefined && chunk.length) {
      const value = ((odd | (chunk[0] << 8)) << 16) >> 16;
      sum += (value / 32768) ** 2;
      count++;
      index = 1;
      odd = undefined;
    }
    for (; index + 1 < chunk.length; index += 2) {
      sum += (chunk.readInt16LE(index) / 32768) ** 2;
      count++;
    }
    if (index < chunk.length) odd = chunk[index];
    if (count) onLevel?.(Math.min(1, Math.sqrt(sum / count) * 5));
  });
  let deadline = setTimeout(kill, 12000);
  try {
    signal.throwIfAborted();
    if (!child.stdout) throw new Error('The microphone has no audio output.');
    for await (const data of child.stdout) {
      if (!Buffer.isBuffer(data)) throw new Error('Invalid microphone output.');
      clearTimeout(deadline);
      deadline = setTimeout(kill, 8000);
      signal.throwIfAborted();
      for (let offset = 0; offset < data.length; offset += 64000)
        yield data.subarray(offset, offset + 64000);
    }
    signal.throwIfAborted();
    if (!(await completion))
      throw new Error(
        'Microphone capture failed. Check microphone permission and the system input device.',
      );
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', kill);
    process.removeListener('exit', kill);
    if (child.exitCode === null && child.signalCode === null) kill();
    await completion;
  }
}
