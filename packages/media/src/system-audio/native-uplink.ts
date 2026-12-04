/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Readable } from 'node:stream';
import {
  classifyIpOrHost,
  MEDIA_API_PATHS,
  type NativeDriverPcmDiagnostics,
} from '@haus/core/media';
import { MACOS_HAL_DEFAULT_UID } from './lifecycle.js';
import { openNativeRouteChannel } from './native-channel.js';
import { HausWirePacketKind, type HausMediaTransportClient } from '../transport/index.js';
import { readDriverPcmDiagnostics } from './diagnostics.js';
import { PcmUplinkQueue } from './queue.js';

export interface NativePcmUplinkChunk {
  readonly pcm: Buffer;
  readonly channels: number;
  readonly ptsUs: number;
  readonly eof: boolean;
}

export interface NativeUplinkTelemetry {
  readonly sentChunks: number;
  readonly sentBytes: number;
  readonly droppedChunks: number;
  readonly captureReason?: string;
  readonly capturedFrames: number;
  readonly droppedFrames: number;
  readonly captureMissingFrames: number;
  readonly queuedBatches: number;
  readonly maxQueuedBatchesObserved: number;
}

export interface NativeSystemAudioUplinkOptions {
  readonly routeId: string;
  readonly driverUid?: string;
  readonly nativeOutputBinary?: string;
  readonly platform?: NodeJS.Platform;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly batchMs?: number;
  readonly maxQueuedBatches?: number;
  readonly excludePids?: readonly number[];
  /** Raw float32le PCM stream (e.g. Linux PipeWire/PulseAudio monitor) when not spawning `--capture-driver`. */
  readonly pcmStream?: Readable;
  /** Direct Hub HTTP target for zero-base64 `application/octet-stream` streaming. */
  readonly hubTarget?: () => { readonly url: string; readonly token: string } | null;
  /** Explicit compatibility mode for older Hubs. Never selected after native admission fails. */
  readonly transport?: 'native' | 'http-compatibility';
  /** Fallback sink when direct Hub HTTP target is absent (e.g. ManagementPort or in-process test). */
  readonly sendBinaryChunk?: (chunk: NativePcmUplinkChunk) => Promise<unknown>;
  readonly spawnProc?: typeof spawn;
  readonly onReady?: (info: {
    readonly reason: string;
    readonly sampleRate: number;
    readonly channels: number;
  }) => void;
  readonly onTelemetry?: (telemetry: NativeUplinkTelemetry) => void;
  readonly onDiagnostics?: (diagnostics: NativeDriverPcmDiagnostics) => void;
  readonly onError?: (err: unknown) => void;
}

function postBinaryChunkToHub(
  baseUrl: string,
  token: string,
  routeId: string,
  chunk: NativePcmUplinkChunk,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(MEDIA_API_PATHS.routePcm(routeId), baseUrl);
    if (
      parsed.protocol !== 'https:' &&
      (parsed.protocol !== 'http:' || classifyIpOrHost(parsed.hostname) !== 'loopback')
    ) {
      reject(new Error('system_audio_uplink_requires_encryption'));
      return;
    }
    const fn = parsed.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = fn(
      parsed,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/octet-stream',
          'content-length': String(chunk.pcm.byteLength),
          'x-haus-channels': String(chunk.channels),
          'x-haus-pts-us': String(Math.round(chunk.ptsUs)),
          ...(chunk.eof ? { 'x-haus-eof': '1' } : {}),
        },
        timeout: 4000,
      },
      (res) => {
        res.resume();
        if ((res.statusCode ?? 500) >= 400) {
          reject(new Error(`system_audio_uplink_http_${res.statusCode ?? 500}`));
          return;
        }
        resolve();
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('system_audio_uplink_timeout'));
    });
    req.on('error', reject);
    req.end(chunk.pcm);
  });
}

/**
 * Streams real Float32LE PCM directly from the OS virtual playback driver (`--capture-driver`
 * on macOS via the authenticated HAL PCM broker; raw monitor stream on Linux)
 * with zero microphone capture and bounded 20ms batching.
 */
export function startSystemAudioNativeUplink(options: NativeSystemAudioUplinkOptions): () => void {
  const platform = options.platform ?? process.platform;
  const sampleRate = options.sampleRate ?? 48_000;
  const channels = options.channels ?? 2;
  const batchMs = Math.max(10, Math.min(40, options.batchMs ?? 20));
  const maxQueuedBatches = Math.max(1, options.maxQueuedBatches ?? 3);
  if (
    !Number.isInteger(sampleRate) ||
    sampleRate < 8000 ||
    sampleRate > 192000 ||
    !Number.isInteger(channels) ||
    channels < 1 ||
    channels > 12 ||
    !Number.isFinite(batchMs) ||
    !Number.isInteger(maxQueuedBatches) ||
    maxQueuedBatches > 8
  ) {
    options.onError?.(new Error('invalid_system_audio_uplink_format_or_buffer_limit'));
    return () => undefined;
  }
  const frameBytes = channels * 4;
  const targetBatchBytes = Math.max(
    frameBytes,
    Math.round((sampleRate * batchMs) / 1000) * frameBytes,
  );
  const inputPcmStream = options.pcmStream;
  const driverUid = options.driverUid ?? MACOS_HAL_DEFAULT_UID;
  const spawnProc = options.spawnProc ?? spawn;

  let stopped = false;
  let frameBuf: Buffer = Buffer.alloc(0);
  let accum: Buffer[] = [];
  let accumBytes = 0;
  let accumPtsUs = 0;
  let expectedInputPtsUs: number | undefined;
  let rawStreamFrames = 0;
  let droppedChunks = 0;
  let droppedFrames = 0;
  let capturedFrames = 0;
  let captureMissingFrames = 0;
  let captureReason: string | undefined;
  let captureReady = Boolean(options.pcmStream);
  let child: ChildProcess | undefined;
  let pcmFdStream: Readable | null = null;
  let rawRemainder: Buffer = Buffer.alloc(0);
  let nativeChannel: Promise<HausMediaTransportClient> | undefined;
  let nativeClient: HausMediaTransportClient | undefined;

  const fail = (error: unknown) => {
    if (stopped) return;
    stop();
    options.onError?.(error);
  };

  const prepareNative = (): Promise<unknown> | undefined => {
    const target = options.hubTarget?.();
    if (!target || options.transport === 'http-compatibility') return;
    nativeChannel ??= openNativeRouteChannel({
      ...target,
      routeId: options.routeId,
      sampleRate,
      channels,
    }).then((channel) => {
      if (stopped) channel.close();
      else nativeClient = channel;
      return channel;
    });
    return nativeChannel;
  };

  const deliverChunk = (chunk: NativePcmUplinkChunk): void | Promise<unknown> => {
    const target = options.hubTarget?.();
    if (target) {
      if (options.transport !== 'http-compatibility') {
        if (!nativeClient) {
          const prepared = prepareNative();
          if (!prepared) throw new Error('system_audio_uplink_target_unavailable');
          return prepared.then(() => (stopped ? undefined : deliverChunk(chunk)));
        }
        const writable = nativeClient.send({
          kind: chunk.eof ? HausWirePacketKind.Goodbye : HausWirePacketKind.AudioPcm,
          flags: 0,
          ptsUs: BigInt(Math.round(chunk.ptsUs)),
          payload: chunk.pcm,
        });
        if (!writable) return nativeClient.waitForDrain();
        return;
      }
      return postBinaryChunkToHub(target.url, target.token, options.routeId, chunk);
    }
    if (options.sendBinaryChunk) return options.sendBinaryChunk(chunk);
    throw new Error('system_audio_uplink_target_unavailable');
  };

  const queue = new PcmUplinkQueue({
    capacity: maxQueuedBatches,
    deliver: (batch) => deliverChunk({ ...batch, channels, eof: false }),
    onError: fail,
    onSent: () =>
      options.onTelemetry?.({
        sentChunks: queue.sentChunks,
        sentBytes: queue.sentBytes,
        droppedChunks: droppedChunks + queue.droppedChunks,
        captureReason,
        capturedFrames,
        droppedFrames: droppedFrames + queue.droppedBytes / frameBytes,
        captureMissingFrames,
        queuedBatches: queue.queued,
        maxQueuedBatchesObserved: queue.maxQueued,
      }),
  });

  const enqueueSlice = async (pcmSlice: Buffer, ptsUs: number) => {
    if (stopped || pcmSlice.byteLength === 0) return;
    if (pcmSlice.byteLength % frameBytes !== 0 || !Number.isSafeInteger(ptsUs) || ptsUs < 0) {
      fail(new Error('system_audio_capture_invalid_pcm'));
      return;
    }
    if (
      expectedInputPtsUs !== undefined &&
      Math.abs(ptsUs - expectedInputPtsUs) > 1_000_000 / sampleRate
    ) {
      if (ptsUs < expectedInputPtsUs) {
        fail(new Error('system_audio_capture_reordered_pcm'));
        return;
      }
      // A stale-frame drop starts a new timestamp span. Never concatenate across a gap
      // and label the result as continuous audio from the previous span.
      captureMissingFrames += Math.round(((ptsUs - expectedInputPtsUs) * sampleRate) / 1_000_000);
      if (accumBytes > 0) {
        droppedChunks++;
        droppedFrames += accumBytes / frameBytes;
      }
      accum = [];
      accumBytes = 0;
    }
    capturedFrames += pcmSlice.byteLength / frameBytes;
    expectedInputPtsUs = ptsUs + (pcmSlice.byteLength / frameBytes / sampleRate) * 1_000_000;
    if (accumBytes === 0) accumPtsUs = ptsUs;
    accum.push(pcmSlice);
    accumBytes += pcmSlice.byteLength;
    while (accumBytes >= targetBatchBytes) {
      const merged = Buffer.concat(accum, accumBytes);
      const batch = merged.subarray(0, targetBatchBytes);
      const rem = merged.subarray(targetBatchBytes);
      accum = rem.byteLength > 0 ? [rem] : [];
      accumBytes = rem.byteLength;
      const batchPts = accumPtsUs;
      accumPtsUs += Math.round((targetBatchBytes / frameBytes / sampleRate) * 1_000_000);
      if (!(await queue.push({ pcm: batch, ptsUs: batchPts }))) return;
    }
  };

  if (inputPcmStream) {
    captureReason = 'external_pcm_stream';
    const prepared = prepareNative();
    if (prepared) {
      inputPcmStream.pause();
      void prepared.then(() => {
        if (!stopped) inputPcmStream.resume();
      }, fail);
    }
    inputPcmStream.on('data', (chunk: Buffer) => {
      if (stopped || chunk.byteLength === 0) return;
      inputPcmStream.pause();
      void (async () => {
        const input = rawRemainder.length > 0 ? Buffer.concat([rawRemainder, chunk]) : chunk;
        const aligned = input.byteLength - (input.byteLength % frameBytes);
        rawRemainder = Buffer.from(input.subarray(aligned));
        if (aligned <= 0) return;
        const ptsUs = Math.round((rawStreamFrames / sampleRate) * 1_000_000);
        rawStreamFrames += aligned / frameBytes;
        await enqueueSlice(Buffer.from(input.subarray(0, aligned)), ptsUs);
      })().then(() => {
        if (!stopped) inputPcmStream.resume();
      }, fail);
    });
    inputPcmStream.on('error', (err) => {
      fail(err);
    });
  } else {
    if (platform !== 'darwin') {
      options.onError?.(new Error(`system_audio_direct_capture_unsupported_platform:${platform}`));
      return () => undefined;
    }
    if (!options.nativeOutputBinary) {
      options.onError?.(new Error('system_audio_native_binary_missing'));
      return () => undefined;
    }
    try {
      const env =
        options.excludePids && options.excludePids.length > 0
          ? {
              ...process.env,
              HAUS_TAP_EXCLUDE_PIDS: options.excludePids
                .filter((p) => Number.isInteger(p) && p > 1)
                .join(','),
            }
          : process.env;
      child = spawnProc(
        options.nativeOutputBinary,
        [
          '--capture-driver',
          driverUid,
          '--capture-out-fd',
          '4',
          '--sample-rate',
          String(sampleRate),
          '--channels',
          String(channels),
        ],
        { stdio: ['pipe', 'pipe', 'ignore', 'ignore', 'pipe'], shell: false, env },
      );
    } catch (err) {
      options.onError?.(err);
      return () => undefined;
    }

    let statusBuf = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stopped) return;
      statusBuf += chunk.toString('utf8');
      if (statusBuf.length > 65536) {
        fail(new Error('system_audio_capture_invalid_status'));
        return;
      }
      const lines = statusBuf.split('\n');
      statusBuf = lines.pop() ?? '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('{')) continue;
        let value: unknown;
        try {
          value = JSON.parse(line);
        } catch {
          continue;
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const msg = value as Record<string, unknown>;
        const diagnostics = readDriverPcmDiagnostics(msg);
        if (msg.type === 'ready' && typeof msg.reason === 'string') {
          if (
            msg.reason !== 'shm_capture' ||
            msg.backend !== 'driver-ipc' ||
            msg.sampleFormat !== 'float32le' ||
            msg.sampleRate !== sampleRate ||
            msg.channels !== channels
          ) {
            fail(new Error('system_audio_capture_backend_or_format_mismatch'));
            return;
          }
          captureReady = true;
          const prepared = prepareNative();
          if (prepared)
            void prepared.then(() => {
              if (!stopped) pcmFdStream?.resume();
            }, fail);
          else pcmFdStream?.resume();
          captureReason = msg.reason;
          options.onReady?.({
            reason: msg.reason,
            sampleRate,
            channels,
          });
        } else if (msg.type === 'unavailable' && typeof msg.reason === 'string') {
          fail(new Error(`Haus Audio direct capture unavailable: ${msg.reason}`));
        }
        if (!stopped && captureReady && diagnostics) options.onDiagnostics?.(diagnostics);
      }
    });

    pcmFdStream = child.stdio[4] as Readable | null;
    // Hold the bounded OS pipe until the independent stdout pipe confirms the backend.
    pcmFdStream?.pause();
    pcmFdStream?.on('data', (chunk: Buffer) => {
      if (stopped) return;
      pcmFdStream?.pause();
      frameBuf = frameBuf.length > 0 ? Buffer.concat([frameBuf, chunk]) : chunk;
      void processDriverBuffer().then(() => {
        if (!stopped && captureReady) pcmFdStream?.resume();
      }, fail);
    });

    const processDriverBuffer = async (): Promise<void> => {
      while (!stopped && frameBuf.length >= 4) {
        const payloadLen = frameBuf.readUInt32LE(0);
        if (
          payloadLen < 8 + frameBytes ||
          payloadLen > 1024 * 1024 ||
          (payloadLen - 8) % frameBytes !== 0
        ) {
          throw new Error('system_audio_capture_invalid_packet');
        }
        if (frameBuf.length < 4 + payloadLen) return;
        const ptsSec = frameBuf.readDoubleLE(4);
        if (!Number.isFinite(ptsSec) || ptsSec < 0) {
          throw new Error('system_audio_capture_invalid_timestamp');
        }
        // stdout and fd 4 are independent pipes; only release PCM after driver-only readiness.
        if (!captureReady) throw new Error('system_audio_capture_pcm_before_ready');
        const pcmSlice = Buffer.from(frameBuf.subarray(12, 4 + payloadLen));
        frameBuf = frameBuf.subarray(4 + payloadLen);
        await enqueueSlice(pcmSlice, Math.round(ptsSec * 1_000_000));
      }
    };

    child.on('error', (err) => {
      fail(err);
    });
    child.on('exit', (code) => {
      if (!stopped) fail(new Error(`Haus Audio direct capture exited:${code ?? 'signal'}`));
    });
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    queue.stop();
    options.pcmStream?.pause();
    pcmFdStream?.pause();
    accum = [];
    accumBytes = 0;
    rawRemainder = Buffer.alloc(0);
    void nativeChannel?.then(
      (channel) => channel.close(),
      () => undefined,
    );
    try {
      child?.stdin?.end();
      child?.kill('SIGTERM');
    } catch {
      // Already exited
    }
    if (options.transport === 'http-compatibility' || !options.hubTarget)
      void deliverChunk({
        pcm: Buffer.alloc(0),
        channels,
        ptsUs: accumPtsUs,
        eof: true,
      })?.catch(() => undefined);
  }
  return stop;
}
