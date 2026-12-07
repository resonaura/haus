/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { defaultMediaRuntime, MediaRuntime } from './tools.js';
import type { MediaRuntime as MediaRuntimeType } from './tools.js';

export interface RawVideoDecoderOptions {
  source: string;
  width: number;
  height: number;
  fps: number;
  headers?: string;
  runtime?: MediaRuntimeType;
  spawnProcess?: typeof spawn;
}

/** Starts a bounded RGB frame decoder for consumers that process live video. */
export function spawnRawVideoDecoder({
  source,
  width,
  height,
  fps,
  headers,
  runtime = defaultMediaRuntime,
  spawnProcess,
}: RawVideoDecoderOptions): ChildProcess {
  if (
    !source ||
    !Number.isInteger(width) ||
    width < 1 ||
    width > 4096 ||
    !Number.isInteger(height) ||
    height < 1 ||
    height > 4096 ||
    !Number.isFinite(fps) ||
    fps <= 0 ||
    fps > 60
  )
    throw new Error('invalid_media_decoder_profile');
  const processRuntime = spawnProcess
    ? new MediaRuntime({ tools: runtime.tools, spawnProcess })
    : runtime;
  return processRuntime.spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-filter_threads',
      '1',
      /^rtsps?:/.test(source) ? '-timeout' : '-rw_timeout',
      '15000000',
      '-threads',
      '1',
      ...(headers ? ['-headers', headers] : []),
      ...(/^rtsps?:/.test(source)
        ? ['-rtsp_transport', 'tcp']
        : /\.m3u8(?:$|[?#])/i.test(source)
          ? ['-live_start_index', '-1']
          : []),
      '-i',
      source,
      '-an',
      '-vf',
      // Decode interframes before sampling: sparse keyframes can otherwise freeze activity analysis.
      `fps=${fps},scale=${width}:${height}:flags=area`,
      '-threads',
      '1',
      '-pix_fmt',
      'bgr24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

export interface ExtractRawBgrFrameOptions {
  readonly inputPath?: string;
  readonly imageBuffer?: Buffer;
  readonly timestampSeconds?: number;
  readonly width?: number;
  readonly height?: number;
  readonly timeoutMs?: number;
  readonly runtime?: MediaRuntimeType;
}

/** Extracts a single scaled raw BGR24 frame from a local recording or encoded image buffer. */
export async function extractRawBgrFrame({
  inputPath,
  imageBuffer,
  timestampSeconds = 0,
  width = 320,
  height = 180,
  timeoutMs = 15_000,
  runtime = defaultMediaRuntime,
}: ExtractRawBgrFrameOptions): Promise<Buffer> {
  if (
    (!inputPath && !imageBuffer) ||
    !Number.isInteger(width) ||
    width < 16 ||
    width > 4096 ||
    !Number.isInteger(height) ||
    height < 16 ||
    height > 4096
  ) {
    throw new Error('invalid_media_decoder_profile');
  }
  const expectedBytes = width * height * 3;
  const seekSeconds =
    typeof timestampSeconds === 'number' &&
    Number.isFinite(timestampSeconds) &&
    timestampSeconds > 0
      ? timestampSeconds
      : 0;
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    ...(inputPath && seekSeconds > 0 ? ['-ss', seekSeconds.toFixed(3)] : []),
    '-i',
    inputPath ?? 'pipe:0',
    '-an',
    '-frames:v',
    '1',
    '-vf',
    `scale=${width}:${height}:flags=area`,
    '-pix_fmt',
    'bgr24',
    '-f',
    'rawvideo',
    'pipe:1',
  ];

  return new Promise<Buffer>((resolve, reject) => {
    const child = runtime.spawn('ffmpeg', args, {
      stdio: [imageBuffer ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let total = 0;
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('media_frame_extract_timeout'));
    }, timeoutMs);
    timer.unref();

    child.stdout?.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total <= expectedBytes + 65536) chunks.push(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error('media_frame_extract_failed'));
        return;
      }
      const frame = Buffer.concat(chunks);
      if (frame.length < expectedBytes) {
        reject(new Error('media_frame_extract_incomplete'));
        return;
      }
      resolve(frame.subarray(0, expectedBytes));
    });
    if (imageBuffer && child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(imageBuffer);
    }
  });
}
