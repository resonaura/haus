/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { decodeVideoFrames, type MediaRuntime, type VideoFrame } from '@haus/media/pipeline';
import type { PlaybackAudioOptions } from '@haus/media/audio';
import { openLocalMediaRelay } from '@haus/media/stream';

export interface NativeLiveTransportOptions {
  readonly media: MediaRuntime;
  readonly cameraId: string;
  readonly readMedia: (url: string, range: string | null, signal: AbortSignal) => Promise<Response>;
  readonly scope: AbortSignal;
  readonly audio?: PlaybackAudioOptions;
}

/**
 * Overlap the Hub/NVR `live.ts` HTTP roundtrip with local loopback relay creation and FFmpeg
 * process startup. Falls back cleanly (`return false`) when the Hub reports 404/405/501.
 */
export async function* streamNativeLiveTransport({
  media,
  cameraId,
  readMedia,
  scope,
  audio,
}: NativeLiveTransportOptions): AsyncGenerator<VideoFrame, boolean> {
  const url = `haus-media://streams/${cameraId}/live.ts`;
  const attempt = new AbortController();
  const nativeScope = AbortSignal.any([scope, attempt.signal]);
  let unsupported = false;
  let transportError: Error | undefined;
  let consumed = false;

  const initialReady = readMedia(url, null, nativeScope).then(
    async (response) => {
      if (response.ok) return response;
      const status = response.status;
      await response.body?.cancel().catch(() => undefined);
      if ([404, 405, 501].includes(status)) unsupported = true;
      else transportError = new Error('The camera transport is unavailable.');
      attempt.abort();
      return undefined;
    },
    (error: unknown) => {
      if (!nativeScope.aborted) {
        transportError =
          error instanceof Error ? error : new Error('The camera transport is unavailable.');
        attempt.abort();
      }
      return undefined;
    },
  );

  let relay: Awaited<ReturnType<typeof openLocalMediaRelay>> | undefined;
  try {
    relay = await openLocalMediaRelay(
      async (_range, requestSignal) => {
        if (!consumed) {
          consumed = true;
          const response = await initialReady;
          if (response) return response;
          return new Response(null, { status: unsupported ? 404 : 502 });
        }
        return readMedia(url, null, requestSignal);
      },
      scope,
      'live.ts',
    );
    if (transportError) throw transportError;
    if (unsupported) return false;
    yield* decodeVideoFrames(media, {
      source: relay.url,
      live: true,
      hls: false,
      discardPreroll: true,
      audio,
      signal: nativeScope,
    });
    return true;
  } catch (error) {
    if (scope.aborted) throw scope.reason;
    if (transportError) throw transportError;
    if (unsupported) return false;
    throw error;
  } finally {
    attempt.abort();
    await relay?.close();
    if (!consumed) {
      const pending = await initialReady.catch(() => undefined);
      await pending?.body?.cancel().catch(() => undefined);
    }
  }
}

export interface RecordingRelay {
  readonly url: URL;
  close(): Promise<void>;
}

/** Overlap the initial bytes=0- recording fetch (moov + first GOP) with FFmpeg startup. */
export async function openPrefetchedRecordingRelay(
  readMedia: (range: string | null, signal: AbortSignal) => Promise<Response>,
  scope: AbortSignal,
): Promise<RecordingRelay> {
  let consumed = false;
  const initialReady = readMedia('bytes=0-', scope).catch((error: unknown) => {
    if (scope.aborted) return undefined;
    throw error;
  });
  void initialReady.catch(() => undefined);
  let relay: Awaited<ReturnType<typeof openLocalMediaRelay>>;
  try {
    relay = await openLocalMediaRelay(async (range, reqSignal) => {
      if (!consumed && (range === null || range === 'bytes=0-')) {
        consumed = true;
        const prefetched = await initialReady;
        if (prefetched) return prefetched;
      }
      return readMedia(range, reqSignal);
    }, scope);
  } catch (error) {
    if (!consumed) {
      const pending = await initialReady.catch(() => undefined);
      await pending?.body?.cancel().catch(() => undefined);
    }
    throw error;
  }
  return {
    url: relay.url,
    async close() {
      await relay.close();
      if (!consumed) {
        const pending = await initialReady.catch(() => undefined);
        await pending?.body?.cancel().catch(() => undefined);
      }
    },
  };
}
