/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { MediaRuntime } from './tools.js';
import { VideoBitmapReader } from './bitmap.js';
import { latestFrames } from './latest.js';
import { VideoTimestamps } from './timestamps.js';

export interface VideoFrame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly format: 'bgra';
  readonly time?: number;
}

interface VideoDecodeOptions {
  /** URL supplied by the local playback relay. No session credentials cross this boundary. */
  readonly source: URL;
  /** Omit the profile to retain source resolution and frame cadence. */
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  readonly live?: boolean;
  readonly hls?: boolean;
  readonly startSeconds?: number;
  readonly signal: AbortSignal;
}

const FIRST_FRAME_TIMEOUT_MS = 20_000;
const FRAME_TIMEOUT_MS = 8000;

/** Decode a paced video stream to packed pixels without buffering multiple decoded frames. */
export async function* decodeVideoFrames(
  runtime: MediaRuntime,
  {
    source,
    width,
    height,
    fps,
    live = false,
    hls = false,
    startSeconds,
    signal,
  }: VideoDecodeOptions,
): AsyncGenerator<VideoFrame> {
  if (source.origin !== `http://127.0.0.1:${source.port}` || source.username || source.password) {
    throw new Error('Video decoding requires a local HTTP relay.');
  }
  const profiled = width !== undefined || height !== undefined || fps !== undefined;
  if (
    profiled &&
    (!Number.isInteger(width) ||
      (width ?? 0) < 2 ||
      (width ?? Infinity) > 4096 ||
      !Number.isInteger(height) ||
      (height ?? 0) < 2 ||
      (height ?? Infinity) > 2160 ||
      !Number.isInteger(fps) ||
      (fps ?? 0) < 1 ||
      (fps ?? Infinity) > 60)
  )
    throw new Error('Invalid video frame profile.');

  signal.throwIfAborted();
  const stalled = new AbortController();
  const scope = AbortSignal.any([signal, stalled.signal]);
  const seekArgs =
    typeof startSeconds === 'number' && Number.isFinite(startSeconds) && startSeconds > 0
      ? ['-ss', String(startSeconds)]
      : [];
  const child = runtime.spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'info',
      '-nostdin',
      '-rw_timeout',
      '10000000',
      '-protocol_whitelist',
      'http,tcp,crypto',
      ...(live
        ? ['-probesize', '262144', '-analyzeduration', '200000', '-flags', 'low_delay']
        : []),
      // HLS arrives in segment bursts; only continuous live input carries its own pacing.
      ...(!live || hls ? ['-re'] : []),
      ...(hls ? ['-live_start_index', '-1'] : []),
      '-hwaccel',
      'auto',
      ...(live ? ['-f', hls ? 'hls' : 'mpegts'] : []),
      ...seekArgs,
      '-i',
      source.href,
      '-map',
      '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      profiled
        ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:-1:-1,setsar=1,fps=${fps}`
        : 'vflip,showinfo=checksum=0',
      '-pix_fmt',
      'bgra',
      ...(profiled
        ? ['-f', 'rawvideo']
        : ['-fps_mode', 'passthrough', '-c:v', 'bmp', '-f', 'image2pipe']),
      '-flush_packets',
      '1',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const timestamps = new VideoTimestamps();
  const timingAvailable = Boolean(child.stderr);
  child.stderr?.on('data', (bytes: Buffer) => {
    try {
      timestamps.read(bytes);
    } catch {
      stalled.abort(new Error('Invalid video timing.'));
    }
  });
  child.stderr?.once('end', () => timestamps.finish());
  const completion = new Promise<boolean>((resolve) => {
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
  const cancel = () => child.kill('SIGKILL');
  const abortStalledDecoder = () =>
    stalled.abort(new Error('The camera stopped delivering video frames.'));
  let frameDeadline = setTimeout(abortStalledDecoder, FIRST_FRAME_TIMEOUT_MS);
  process.once('exit', cancel);
  scope.addEventListener('abort', cancel, { once: true });
  try {
    scope.throwIfAborted();
    const stdout = child.stdout;
    if (!stdout) throw new Error('The video decoder has no output.');
    const output = stdout;
    const frameLength = (width ?? 0) * (height ?? 0) * 4;
    let pixels = profiled ? Buffer.allocUnsafe(frameLength) : Buffer.alloc(0);
    let filled = 0;
    const bitmap = new VideoBitmapReader();
    let frameIndex = 0;
    let firstTime: number | undefined;
    async function* read(): AsyncGenerator<VideoFrame> {
      for await (const chunk of output) {
        const bytes: unknown = chunk;
        if (!Buffer.isBuffer(bytes)) throw new Error('Invalid video decoder output.');
        if (!profiled) {
          for (const frame of bitmap.read(bytes)) {
            const time = timingAvailable ? await timestamps.take(frameIndex++, scope) : undefined;
            firstTime ??= time;
            clearTimeout(frameDeadline);
            frameDeadline = setTimeout(abortStalledDecoder, FRAME_TIMEOUT_MS);
            yield time === undefined
              ? frame
              : { ...frame, time: Math.max(0, time - (firstTime ?? 0)) + (startSeconds ?? 0) };
          }
          continue;
        }
        let offset = 0;
        while (offset < bytes.length) {
          scope.throwIfAborted();
          const copied = bytes.copy(pixels, filled, offset, offset + frameLength - filled);
          filled += copied;
          offset += copied;
          if (filled !== frameLength) continue;
          clearTimeout(frameDeadline);
          yield { width: width ?? 0, height: height ?? 0, pixels, format: 'bgra' };
          scope.throwIfAborted();
          frameDeadline = setTimeout(abortStalledDecoder, FRAME_TIMEOUT_MS);
          pixels = Buffer.allocUnsafe(frameLength);
          filled = 0;
        }
      }
      bitmap.finish();
      scope.throwIfAborted();
      if (!(await completion) || filled !== 0)
        throw new Error('The video stream ended unexpectedly.');
    }
    if (live) yield* latestFrames(read(), scope, cancel);
    else yield* read();
  } finally {
    clearTimeout(frameDeadline);
    timestamps.finish();
    scope.removeEventListener('abort', cancel);
    process.removeListener('exit', cancel);
    if (child.exitCode === null && child.signalCode === null) cancel();
    await completion;
  }
}
