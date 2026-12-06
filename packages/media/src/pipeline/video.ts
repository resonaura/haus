/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { MediaRuntime } from './tools.js';
import { Readable } from 'node:stream';
import { DecodedAudio } from '../audio/player/session.js';
import type { PlaybackAudioOptions } from '../audio/output.js';
import { videoOutputArgs } from './output.js';
import { VideoBitmapReader } from './bitmap.js';
import { latestFrames } from './latest.js';
import { VideoTimestamps } from './timestamps.js';
import { VideoPlayoutClock } from './playout.js';

export interface VideoFrame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
  readonly format: 'bgra';
  readonly time?: number;
}

export interface VideoDecodeOptions {
  readonly audio?: PlaybackAudioOptions;
  /** URL supplied by the local playback relay. No session credentials cross this boundary. */
  readonly source: URL;
  /** Omit the profile to retain source resolution and frame cadence. */
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  readonly live?: boolean;
  readonly hls?: boolean;
  /** A continuous relay may include cached pictures solely for decoder initialization. */
  readonly discardPreroll?: boolean;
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
    discardPreroll = false,
    startSeconds,
    signal,
    audio,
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
      '-nostats',
      '-loglevel',
      'info',
      '-nostdin',
      '-rw_timeout',
      '10000000',
      '-protocol_whitelist',
      'http,tcp,crypto',
      ...(live
        ? [
            '-fflags',
            '+genpts+discardcorrupt',
            '-probesize',
            '1048576',
            '-analyzeduration',
            '1500000',
            '-flags',
            'low_delay',
          ]
        : []),
      // Live pictures use the presentation clock; a second demux clock stalls segmented inputs.
      ...(!live ? ['-re'] : []),
      ...(hls ? ['-live_start_index', '-1'] : []),
      '-hwaccel',
      'auto',
      ...(live ? ['-f', hls ? 'hls' : 'mpegts'] : []),
      ...seekArgs,
      '-i',
      source.href,
      ...videoOutputArgs({ width, height, fps, audio: Boolean(audio) }),
    ],
    { stdio: audio ? ['ignore', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'] },
  );
  const pcm = audio ? child.stdio?.[3] : undefined;
  const sound =
    audio && child.stderr && pcm instanceof Readable
      ? new DecodedAudio(runtime, audio, scope, live, startSeconds)
      : undefined;
  if (sound && pcm instanceof Readable) sound.attach(pcm);
  else if (audio) audio.onState?.('unavailable');
  const timestamps = new VideoTimestamps();
  const timingAvailable = Boolean(child.stderr);
  child.stderr?.on('data', (bytes: Buffer) => {
    try {
      timestamps.read(bytes);
      sound?.readTiming(bytes);
    } catch {
      stalled.abort(new Error('Invalid video timing.'));
    }
  });
  child.stderr?.once('end', () => {
    timestamps.finish();
    sound?.finishTiming();
  });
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
    let primingTime: number | undefined;
    let firstTime: number | undefined;
    let prepared = false;
    const playout = new VideoPlayoutClock(() => sound?.playbackTime(), scope, { live });
    const stamp = async (frame: VideoFrame): Promise<VideoFrame | undefined> => {
      const time = timingAvailable ? await timestamps.take(frameIndex++, scope) : undefined;
      if (time === undefined || !Number.isFinite(time)) return frame;
      // Decode the cached IDR to initialize references, but wait for live cadence before
      // anchoring video/audio or announcing playback. Duplicate AUD pictures are pre-roll too.
      if (discardPreroll) {
        primingTime ??= time;
        if (time - primingTime < 1 / 120) return undefined;
      }
      firstTime ??= time;
      sound?.setOrigin(firstTime);
      const seconds = Math.max(0, time - (firstTime ?? 0)) + (startSeconds ?? 0);
      if (!prepared) {
        // A cold live audio device overlaps picture startup; video still keeps its own clock.
        if (!live) await sound?.prepare();
        prepared = true;
      }
      if (!(await playout.wait(seconds))) return undefined;
      return { ...frame, time: seconds };
    };
    async function* read(): AsyncGenerator<VideoFrame> {
      for await (const chunk of output) {
        const bytes: unknown = chunk;
        if (!Buffer.isBuffer(bytes)) throw new Error('Invalid video decoder output.');
        if (!profiled) {
          for (const frame of bitmap.read(bytes)) {
            clearTimeout(frameDeadline);
            frameDeadline = setTimeout(
              abortStalledDecoder,
              firstTime === undefined ? FIRST_FRAME_TIMEOUT_MS : FRAME_TIMEOUT_MS,
            );
            const ready = await stamp(frame);
            if (ready) yield ready;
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
          const ready = await stamp({
            width: width ?? 0,
            height: height ?? 0,
            pixels,
            format: 'bgra',
          });
          if (ready) yield ready;
          scope.throwIfAborted();
          frameDeadline = setTimeout(
            abortStalledDecoder,
            firstTime === undefined ? FIRST_FRAME_TIMEOUT_MS : FRAME_TIMEOUT_MS,
          );
          pixels = Buffer.allocUnsafe(frameLength);
          filled = 0;
        }
      }
      bitmap.finish();
      scope.throwIfAborted();
      if (!(await completion) || filled !== 0)
        throw new Error('The video stream ended unexpectedly.');
    }
    // Live presentation always drains the newest paced picture so GPU/UI hiccups never
    // backpressure FFmpeg or overflow the timestamp buffer.
    for await (const frame of live ? latestFrames(read(), scope, cancel) : read()) {
      yield frame;
      // A live picture never waits for the audio device's start acknowledgement.
      if (frame.time !== undefined) await sound?.presentedFrame(frame.time, !live);
    }
    await sound?.finish();
  } finally {
    clearTimeout(frameDeadline);
    timestamps.finish();
    scope.removeEventListener('abort', cancel);
    process.removeListener('exit', cancel);
    if (child.exitCode === null && child.signalCode === null) cancel();
    await sound?.close();
    await completion;
  }
}
