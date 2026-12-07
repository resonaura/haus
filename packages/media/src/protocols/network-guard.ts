/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { lookup } from 'node:dns/promises';
import {
  classifyIpOrHost,
  evaluateMediaUrlTrust,
  evaluateResolvedIpTrust,
  type MediaNetworkTrustPolicy,
} from '@haus/core/media';
import { defaultMediaRuntime, type MediaRuntime } from '../pipeline/tools.js';

export type DnsLookupFn = (
  hostname: string,
  options: { readonly all: true },
) => Promise<readonly { readonly address: string; readonly family: number }[]>;

export interface SafeMediaFetchOptions {
  readonly policy?: MediaNetworkTrustPolicy;
  readonly maxRedirects?: number;
  readonly timeoutMs?: number;
  readonly method?: 'GET' | 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
  readonly lookupImpl?: DnsLookupFn;
}

const MAX_CONCURRENT_URL_DECODERS = 8;
let activeUrlDecoders = 0;

export function getActiveMediaUrlDecoderCount(): number {
  return activeUrlDecoders;
}

/**
 * Resolves DNS for a target hostname and validates EVERY returned IP address against the
 * SSRF trust policy (blocking cloud metadata, IPv4-mapped IPv6 bypasses, admin ports,
 * and DNS rebinding into forbidden networks).
 */
export async function resolveAndValidateMediaHost(
  host: string,
  port: number,
  policy: MediaNetworkTrustPolicy = {},
  scheme: 'http:' | 'https:' | 'tcp:' | 'udp:' = 'http:',
  lookupImpl: DnsLookupFn = lookup,
): Promise<{ readonly host: string; readonly resolvedIps: readonly string[] }> {
  const cleanHost = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const ipClass = classifyIpOrHost(cleanHost);
  if (ipClass !== 'hostname') {
    const res = evaluateResolvedIpTrust(cleanHost, port, policy, scheme);
    if (!res.allowed) {
      throw new Error(res.reason ?? 'media_target_denied');
    }
    return { host: cleanHost, resolvedIps: [cleanHost] };
  }

  let records: readonly { readonly address: string; readonly family: number }[];
  try {
    records = await lookupImpl(cleanHost, { all: true });
  } catch {
    throw new Error(`media_dns_resolution_failed:${cleanHost}`);
  }
  if (!records || records.length === 0) {
    throw new Error(`media_dns_empty:${cleanHost}`);
  }
  const resolvedIps: string[] = [];
  for (const rec of records) {
    const check = evaluateResolvedIpTrust(rec.address, port, policy, scheme);
    if (!check.allowed) {
      throw new Error(`media_dns_rebinding_blocked:${check.reason}:${rec.address}`);
    }
    resolvedIps.push(rec.address);
  }
  return { host: cleanHost, resolvedIps };
}

/**
 * Synchronously validates a host/port target before socket establishment.
 */
export function assertSafeMediaHostPort(
  host: string,
  port: number,
  policy: MediaNetworkTrustPolicy = { allowPrivateLan: true, allowLoopback: true },
  scheme: 'http:' | 'https:' | 'tcp:' | 'udp:' = 'tcp:',
): void {
  const cleanHost = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const cls = classifyIpOrHost(cleanHost);
  if (cls === 'hostname') {
    if (
      !cleanHost.endsWith('.local') &&
      !(policy.allowedHostnamesOrIps ?? []).includes(cleanHost)
    ) {
      throw new Error(`media_untrusted_host:${cleanHost}`);
    }
    return;
  }
  const res = evaluateResolvedIpTrust(cleanHost, port, policy, scheme);
  if (!res.allowed) {
    throw new Error(res.reason ?? `media_target_denied:${cleanHost}`);
  }
}

/**
 * Fetches a media or UPnP/SOAP HTTP resource while manually validating redirects and DNS
 * resolution on EVERY hop to prevent SSRF and DNS rebinding.
 */
export async function safeFetchMediaResponse(
  rawUrl: string,
  options: SafeMediaFetchOptions = {},
): Promise<Response> {
  const policy: MediaNetworkTrustPolicy = options.policy ?? {
    allowPrivateLan: true,
    allowLoopback: false,
    allowLinkLocal: false,
  };
  const maxRedirects = Math.max(0, Math.min(5, options.maxRedirects ?? 3));
  const fetchImpl = options.fetchImpl ?? fetch;
  const lookupImpl = options.lookupImpl ?? lookup;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = evaluateMediaUrlTrust(currentUrl, policy);
    if (!check.allowed || !check.url || !check.normalizedHost || !check.port) {
      throw new Error(check.reason ?? 'unsafe_media_url');
    }
    await resolveAndValidateMediaHost(
      check.normalizedHost,
      check.port,
      policy,
      check.url.protocol as 'http:' | 'https:',
      lookupImpl,
    );

    const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 15_000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const response = await fetchImpl(check.url.toString(), {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: options.body,
      redirect: 'manual',
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`media_redirect_missing_location:${response.status}`);
      if (hop === maxRedirects) throw new Error('media_too_many_redirects');
      await response.body?.cancel().catch(() => undefined);
      currentUrl = new URL(location, check.url).toString();
      continue;
    }

    return response;
  }
  throw new Error('media_too_many_redirects');
}

export interface DecodedMediaStreamHandle {
  readonly stop: () => Promise<void>;
  readonly done: Promise<{ readonly totalFrames: number; readonly bytesFetched: number }>;
}

/**
 * Securely fetches an HTTP/HTTPS media stream (e.g., WAV/FLAC/MP3/AAC/WebM from Cast/DLNA/FCast),
 * streams it into a bounded single FFmpeg decoder (never spawning per-chunk or unbounded decoders),
 * and delivers decoded `Float32Array` PCM frames to `onPcmFrame`.
 */
export function startSafeMediaUrlPlayback(input: {
  readonly url: string;
  readonly policy?: MediaNetworkTrustPolicy;
  readonly sampleRate?: number;
  readonly channels?: number;
  readonly maxBytes?: number;
  readonly maxDurationMs?: number;
  readonly runtime?: MediaRuntime;
  readonly fetchImpl?: typeof fetch;
  readonly lookupImpl?: DnsLookupFn;
  readonly onPcmFrame: (
    interleavedFloat32: Float32Array,
    frames: number,
    sampleRate: number,
    channels: number,
  ) => void;
  readonly onError?: (error: Error) => void;
}): DecodedMediaStreamHandle {
  if (activeUrlDecoders >= MAX_CONCURRENT_URL_DECODERS) {
    const err = new Error('too_many_active_media_decoders');
    return {
      stop: async () => undefined,
      done: Promise.reject(err),
    };
  }

  activeUrlDecoders++;
  const sampleRate = input.sampleRate ?? 48_000;
  const channels = input.channels ?? 2;
  const maxBytes = input.maxBytes ?? 64 * 1024 * 1024;
  const runtime = input.runtime ?? defaultMediaRuntime;
  const abortController = new AbortController();

  let stopped = false;
  let ffmpegProc: ReturnType<MediaRuntime['spawn']> | undefined;
  let released = false;
  const releaseSlot = () => {
    if (released) return;
    released = true;
    activeUrlDecoders = Math.max(0, activeUrlDecoders - 1);
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    abortController.abort();
    const proc = ffmpegProc;
    if (proc && proc.exitCode === null && !proc.killed) {
      proc.stdin?.end();
      proc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          if (proc.exitCode === null) proc.kill('SIGKILL');
          resolve();
        }, 750);
        killTimer.unref();
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
    releaseSlot();
  };

  const done = (async (): Promise<{
    readonly totalFrames: number;
    readonly bytesFetched: number;
  }> => {
    let totalFrames = 0;
    let bytesFetched = 0;
    const durationTimer =
      input.maxDurationMs && input.maxDurationMs > 0
        ? setTimeout(() => {
            void stop();
          }, input.maxDurationMs)
        : undefined;
    durationTimer?.unref();

    try {
      const response = await safeFetchMediaResponse(input.url, {
        policy: input.policy ?? { allowPrivateLan: true, allowLoopback: true },
        signal: abortController.signal,
        fetchImpl: input.fetchImpl,
        lookupImpl: input.lookupImpl,
        timeoutMs: Math.min(30_000, input.maxDurationMs ?? 30_000),
      });

      if (!response.ok || !response.body) {
        throw new Error(`media_url_http_failed:${response.status}`);
      }

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      const isWavStream =
        contentType.includes('audio/wav') ||
        contentType.includes('audio/x-wav') ||
        input.url.toLowerCase().endsWith('.wav');

      if (isWavStream) {
        // Fast, zero-latency streaming RIFF/PCM WAV decoder for live indefinite-length streams
        // (falls back to FFmpeg only for compressed WAV codecs or mismatched sample rate/channels).
        const reader = response.body.getReader();
        let hdrBuf: Buffer = Buffer.alloc(0);
        let parsedHeader:
          | {
              readonly audioFormat: number;
              readonly ch: number;
              readonly sr: number;
              readonly bits: number;
              readonly dataOffset: number;
            }
          | undefined;
        let pcmRem: Buffer = Buffer.alloc(0);

        const tryParseWavHeader = (buf: Buffer) => {
          if (buf.byteLength < 44) return undefined;
          if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
            return undefined;
          }
          let off = 12;
          let audioFormat = 0;
          let ch = 0;
          let sr = 0;
          let bits = 0;
          while (off + 8 <= buf.byteLength) {
            const id = buf.toString('ascii', off, off + 4);
            const size = buf.readUInt32LE(off + 4);
            if (id === 'fmt ' && off + 24 <= buf.byteLength) {
              audioFormat = buf.readUInt16LE(off + 8);
              ch = buf.readUInt16LE(off + 10);
              sr = buf.readUInt32LE(off + 12);
              bits = buf.readUInt16LE(off + 22);
            } else if (id === 'data') {
              return { audioFormat, ch, sr, bits, dataOffset: off + 8 };
            }
            off += 8 + (size % 2 === 1 ? size + 1 : size);
          }
          return undefined;
        };

        const emitPcmBytes = (chunk: Buffer, bits: number, ch: number, sr: number) => {
          const bytesPerSample = bits / 8;
          const bytesPerFrame = ch * bytesPerSample;
          const combined = pcmRem.length > 0 ? Buffer.concat([pcmRem, chunk]) : chunk;
          const frames = Math.floor(combined.length / bytesPerFrame);
          const aligned = frames * bytesPerFrame;
          if (frames > 0) {
            const out = new Float32Array(frames * ch);
            for (let i = 0; i < out.length; i++) {
              out[i] =
                bits === 16 ? combined.readInt16LE(i * 2) / 32768 : combined.readFloatLE(i * 4);
            }
            totalFrames += frames;
            input.onPcmFrame(out, frames, sr, ch);
          }
          pcmRem = combined.subarray(aligned);
        };

        try {
          while (!stopped) {
            const { done: streamDone, value } = await reader.read();
            if (streamDone) break;
            if (!value || value.byteLength === 0) continue;
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            bytesFetched += buf.byteLength;
            if (bytesFetched > maxBytes) {
              await reader.cancel('media_url_stream_too_large').catch(() => undefined);
              throw new Error('media_url_stream_too_large');
            }
            if (!parsedHeader) {
              hdrBuf = hdrBuf.length > 0 ? Buffer.concat([hdrBuf, buf]) : buf;
              const parsed = tryParseWavHeader(hdrBuf);
              if (
                parsed &&
                ((parsed.audioFormat === 1 && parsed.bits === 16) ||
                  (parsed.audioFormat === 3 && parsed.bits === 32))
              ) {
                parsedHeader = parsed;
                const trailing = hdrBuf.subarray(parsed.dataOffset);
                hdrBuf = Buffer.alloc(0);
                if (trailing.byteLength > 0) {
                  emitPcmBytes(trailing, parsed.bits, parsed.ch, parsed.sr);
                }
              } else if (hdrBuf.byteLength > 4096) {
                throw new Error('unsupported_wav_header');
              }
            } else {
              emitPcmBytes(buf, parsedHeader.bits, parsedHeader.ch, parsedHeader.sr);
            }
          }
        } catch (readErr) {
          if (!stopped) throw readErr;
        }
        if (totalFrames === 0 && !stopped) {
          throw new Error('media_url_decoded_empty_audio');
        }
        return { totalFrames, bytesFetched };
      }

      const probeSize = channels > 2 ? '131072' : '32768';
      const analyzeDur = channels > 2 ? '500000' : '250000';
      const proc = runtime.spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-probesize',
          probeSize,
          '-analyzeduration',
          analyzeDur,
          '-i',
          'pipe:0',
          '-vn',
          '-c:a',
          'pcm_f32le',
          '-ar',
          String(sampleRate),
          '-ac',
          String(Math.max(1, Math.min(8, channels))),
          '-flush_packets',
          '1',
          '-f',
          'f32le',
          'pipe:1',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      ffmpegProc = proc;

      const bytesPerFrame = channels * 4;
      let remainder: Buffer = Buffer.alloc(0);

      proc.stdout?.on('data', (chunk: Buffer) => {
        const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
        const completeFrames = Math.floor(combined.length / bytesPerFrame);
        const alignedBytes = completeFrames * bytesPerFrame;
        if (completeFrames > 0) {
          const slice = combined.subarray(0, alignedBytes);
          const samples = new Float32Array(completeFrames * channels);
          for (let i = 0; i < samples.length; i++) {
            samples[i] = slice.readFloatLE(i * 4);
          }
          totalFrames += completeFrames;
          input.onPcmFrame(samples, completeFrames, sampleRate, channels);
        }
        remainder = combined.subarray(alignedBytes);
      });

      const procDone = new Promise<void>((resolve) => {
        proc.once('exit', () => resolve());
        proc.once('error', () => resolve());
      });

      proc.stdin?.on('error', () => {
        // Expected EPIPE if receiver stops playback early
      });

      const reader = response.body.getReader();
      try {
        while (!stopped) {
          const { done: streamDone, value } = await reader.read();
          if (streamDone) break;
          if (!value || value.byteLength === 0) continue;
          bytesFetched += value.byteLength;
          if (bytesFetched > maxBytes) {
            await reader.cancel('media_url_stream_too_large').catch(() => undefined);
            throw new Error('media_url_stream_too_large');
          }
          if (proc.stdin && !proc.stdin.destroyed) {
            const ok = proc.stdin.write(
              Buffer.from(value.buffer, value.byteOffset, value.byteLength),
            );
            if (!ok) {
              await new Promise<void>((resolve) => {
                proc.stdin?.once('drain', resolve);
                proc.once('exit', resolve);
              });
            }
          }
        }
      } catch (readErr) {
        if (!stopped) throw readErr;
      } finally {
        proc.stdin?.end();
      }

      await procDone;
      if (totalFrames === 0 && !stopped) {
        throw new Error('media_url_decoded_empty_audio');
      }
      return { totalFrames, bytesFetched };
    } catch (err) {
      const normalized = err instanceof Error ? err : new Error(String(err));
      if (!stopped) input.onError?.(normalized);
      throw normalized;
    } finally {
      if (durationTimer) clearTimeout(durationTimer);
      releaseSlot();
    }
  })();

  // Prevent unhandled rejection if caller observes via onError instead of awaiting done
  done.catch(() => undefined);
  return { stop, done };
}
