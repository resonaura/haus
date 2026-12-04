/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolveCameraTalkbackRouting, sanitizeCameraTalkbackTargets } from '@haus/core/media';
import { defaultMediaRuntime, spawnTalkbackPcmDecoder, type MediaRuntime } from '@haus/media';
import type { HubMediaService } from '../../media/media.service.js';
import type { IPreferencesService } from '../../preferences/preferences.controller.js';

const MAX_TALKBACK_BYTES = 4_000_000;
const MAX_TALKBACK_DURATION_MS = 60_000;
const TALKBACK_SAMPLE_RATE = 48_000;
const TALKBACK_CHANNELS = 2;

export async function hasExternalCameraTalkbackRoute(
  cameraId: string,
  preferences?: IPreferencesService,
): Promise<boolean> {
  if (!preferences) return false;
  const prefs = await preferences.get().catch(() => undefined);
  const targets = sanitizeCameraTalkbackTargets(prefs?.value?.cameraTalkbackTargets);
  const cfg = targets[cameraId];
  if (!cfg) return false;
  const routing = resolveCameraTalkbackRouting(cfg, false);
  return routing.externalDeviceIds.length > 0 || routing.externalHubIds.length > 0;
}

export async function handleExternalTalkbackRedirect(input: {
  readonly cameraId: string;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly busySet: Set<string>;
  readonly preferences?: IPreferencesService;
  readonly mediaService?: HubMediaService;
  readonly mediaRuntime?: MediaRuntime;
  readonly onDecodedPcm?: (samples: Float32Array, frames: number, ptsUs: number) => void;
}): Promise<boolean> {
  if (!input.preferences) return false;
  const prefs = await input.preferences.get().catch(() => undefined);
  const targets = sanitizeCameraTalkbackTargets(prefs?.value?.cameraTalkbackTargets);
  const cfg = targets[input.cameraId];
  if (!cfg) return false;

  const routing = resolveCameraTalkbackRouting(cfg, true);
  const destinations = [...routing.externalDeviceIds, ...routing.externalHubIds];
  if (destinations.length === 0) return false;

  if (
    input.req.headers['x-haus-client'] !== '1' ||
    !String(input.req.headers['content-type']).startsWith('audio/webm')
  ) {
    throw new Error('invalid_audio');
  }
  if (input.busySet.has(input.cameraId)) throw new Error('talkback_busy');
  if (input.req.destroyed || input.res.destroyed) throw new Error('talkback_cancelled');

  input.busySet.add(input.cameraId);
  const runtime = input.mediaRuntime ?? defaultMediaRuntime;
  const gainLinear = Math.max(0, Math.min(1, (cfg.speakerVolumePct ?? 80) / 100));

  let session: Awaited<ReturnType<HubMediaService['openExternalTalkbackSession']>> | undefined;
  let decoder: ReturnType<typeof spawnTalkbackPcmDecoder> | undefined;
  let closed = false;
  let aborted = false;
  let bytesReceived = 0;
  let decodedFrames = 0;
  let remainder: Buffer = Buffer.alloc(0);
  const pendingWrites: Promise<void>[] = [];

  const killDecoder = async () => {
    const proc = decoder;
    if (!proc || proc.exitCode !== null) return;
    try {
      proc.stdin?.end();
    } catch {
      // Ignore already-ended stdin
    }
    if (aborted) proc.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const killTimer = setTimeout(() => {
        if (proc.exitCode === null) proc.kill('SIGKILL');
        resolve();
      }, 1_500);
      killTimer.unref();
      proc.once('exit', () => {
        clearTimeout(killTimer);
        resolve();
      });
    });
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    await killDecoder();
    if (pendingWrites.length > 0) {
      await Promise.allSettled(pendingWrites);
    }
    await session?.close().catch(() => undefined);
    input.busySet.delete(input.cameraId);
    if (!input.res.destroyed) input.res.end();
  };

  try {
    if (input.mediaService) {
      session = await input.mediaService.openExternalTalkbackSession({
        cameraId: input.cameraId,
        destinationIds: destinations,
        sampleRate: TALKBACK_SAMPLE_RATE,
        channels: TALKBACK_CHANNELS,
      });
    }

    decoder = spawnTalkbackPcmDecoder({
      inputFormat: 'webm',
      sampleRate: TALKBACK_SAMPLE_RATE,
      channels: TALKBACK_CHANNELS,
      runtime,
    });

    const bytesPerFrame = TALKBACK_CHANNELS * 4;
    decoder.stdout?.on('data', (chunk: Buffer) => {
      const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      const frameCount = Math.floor(combined.length / bytesPerFrame);
      const aligned = frameCount * bytesPerFrame;
      if (frameCount > 0) {
        const slice = combined.subarray(0, aligned);
        const samples = new Float32Array(frameCount * TALKBACK_CHANNELS);
        for (let i = 0; i < samples.length; i++) {
          samples[i] = Math.max(-1, Math.min(1, slice.readFloatLE(i * 4) * gainLinear));
        }
        const ptsUs = Math.round((decodedFrames * 1_000_000) / TALKBACK_SAMPLE_RATE);
        decodedFrames += frameCount;
        input.onDecodedPcm?.(samples, frameCount, ptsUs);
        if (session) {
          const writeJob = session.writePcm(samples, frameCount, ptsUs).catch(() => undefined);
          pendingWrites.push(writeJob);
        }
      }
      remainder = combined.subarray(aligned);
    });
    decoder.stdin?.on('error', () => {
      // Expected EPIPE if FFmpeg exits early on malformed stream or abort
    });

    timer = setTimeout(() => {
      aborted = true;
      void cleanup();
    }, MAX_TALKBACK_DURATION_MS);
    timer.unref();

    input.res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Haus-Talkback-Mode': cfg.mode,
      'X-Haus-Talkback-Destinations': destinations.join(','),
      'X-Haus-Talkback-Camera-Mic-Active': routing.cameraMicrophoneAllowed ? '1' : '0',
    });
    input.res.flushHeaders();

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      input.req.on('data', (chunk: Buffer) => {
        bytesReceived += chunk.byteLength;
        if (bytesReceived > MAX_TALKBACK_BYTES) {
          aborted = true;
          input.req.destroy();
          finish(new Error('talkback_too_large'));
          return;
        }
        const stdin = decoder?.stdin;
        if (stdin && !stdin.destroyed) {
          const ok = stdin.write(chunk);
          if (!ok) {
            input.req.pause();
            stdin.once('drain', () => {
              if (!closed && !input.req.destroyed) input.req.resume();
            });
          }
        }
      });
      input.req.once('end', () => {
        try {
          decoder?.stdin?.end();
        } catch {
          // Ignore
        }
        finish();
      });
      input.req.once('aborted', () => {
        aborted = true;
        finish();
      });
      input.res.once('close', () => {
        aborted = true;
        finish();
      });
      decoder?.once('error', (err) => {
        aborted = true;
        finish(err);
      });
    });

    await cleanup();

    if (
      !aborted &&
      bytesReceived > 0 &&
      decodedFrames === 0 &&
      (input.mediaService || input.onDecodedPcm)
    ) {
      throw new Error('talkback_decode_empty');
    }
    return true;
  } catch (err) {
    aborted = true;
    await cleanup();
    throw err;
  }
}
