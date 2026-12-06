/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { setTimeout as delay } from 'node:timers/promises';
import { decodeVideoFrames, type MediaRuntime, type VideoFrame } from '@haus/media/pipeline';
import type { PlaybackAudioOptions } from '@haus/media/audio';
import { openLocalHlsRelay } from '@haus/media/stream';
import { parseCameraWarmStatus } from '@haus/core/transport';
import { CameraWarmLease } from '@haus/ui/controls';
import type { HausHelper } from '../../main/helper.js';
import { desktopLog } from '../../main/logging/logger.js';
import { nativeTalkPort } from './talk.js';
import { openPrefetchedRecordingRelay, streamNativeLiveTransport } from './live-transport.js';
import { computeReconnectDelayMs } from '../../shared/camera/retry.js';

type Viewer = Pick<HausHelper, 'request' | 'media' | 'clear'> &
  Partial<Pick<HausHelper, 'startTalk' | 'writeTalk' | 'stopTalk'>>;
type PlaybackStatus = (status: 'playing' | 'reconnecting') => void;
interface RecordingPlaybackOptions {
  readonly original?: boolean;
  readonly startSeconds?: number;
  readonly onStatus?: PlaybackStatus;
  readonly audio?: PlaybackAudioOptions;
}
const STABLE_PLAYBACK_MS = 30_000;
const NATIVE_RETRY_MS = 60_000;
export const CAMERA_STREAM_LIFECYCLE = 10;

interface CameraPlayback {
  readonly hub: string;
  readonly id: string;
  readonly key: string;
  readonly viewer: Viewer;
  readonly lease: CameraWarmLease;
  nativeFailures: number;
  nativeRetryAt: number;
  active?: {
    frames: AsyncGenerator<VideoFrame, void>;
    finished: Promise<void>;
    settle: () => void;
  };
}

async function waitForPlayback(finished: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void finished.then(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
  });
}

export class GpuiCameraStreams {
  readonly lifecycleVersion: number = CAMERA_STREAM_LIFECYCLE;
  get stopping(): boolean {
    return this.shutdown.signal.aborted;
  }
  private readonly shutdown = new AbortController();
  private readonly cameras = new Map<string, CameraPlayback>();
  private readonly recordingViewers = new Map<string, Viewer>();
  private readonly thumbnails = new Map<string, string>();
  private thumbnailBytes = 0;
  private readonly talkJobs = new Set<Promise<void>>();
  private readonly recordings = new Set<AsyncGenerator<VideoFrame, void>>();
  private closing?: Promise<void>;
  private readonly shutdownFailures: unknown[] = [];

  constructor(
    private readonly media: MediaRuntime,
    private readonly createViewer: (hub: string) => Viewer,
    private readonly audioOutput?: PlaybackAudioOptions['output'],
    private readonly liveTransport: 'hls' | 'mpegts' = 'mpegts',
  ) {}

  private windowActive: () => boolean = () => false;
  setWindowActive(read: () => boolean) {
    this.windowActive = read;
  }

  hold(hub: string, id: string, signal: AbortSignal): () => void {
    const scope = AbortSignal.any([this.shutdown.signal, signal]);
    scope.throwIfAborted();
    return this.camera(hub, id).lease.hold(scope);
  }

  prewarm(hub: string, id: string, signal: AbortSignal): () => void {
    const scope = AbortSignal.any([this.shutdown.signal, signal]);
    scope.throwIfAborted();
    return this.camera(hub, id).lease.prewarm(scope);
  }

  private camera(hub: string, id: string): CameraPlayback {
    if (!/^camera\.[a-z0-9_]+$/.test(id)) throw new Error('Invalid camera.');
    const key = `${hub}\0${id}`;
    const existing = this.cameras.get(key);
    if (existing) return existing;
    const viewer = this.createViewer(hub);
    const lease: CameraWarmLease = new CameraWarmLease(
      {
        touch: async (active, signal) => {
          const state = parseCameraWarmStatus(
            await viewer.request(
              { method: 'POST', path: `/api/cameras/${id}/warm`, data: { active } },
              signal,
            ),
          );
          if (active && (!state.warm || state.streamPath !== `/api/cameras/${id}/live/index.m3u8`))
            throw new Error('Haus Hub did not provide an HLS camera stream.');
          return state;
        },
      },
      {
        canRetain: () => this.windowActive(),
        onError: () => desktopLog.warn('Camera warm session requires recovery.'),
        onIdle: () => this.retire(camera),
      },
    );
    const camera: CameraPlayback = {
      hub,
      id,
      key,
      viewer,
      lease,
      nativeFailures: 0,
      nativeRetryAt: 0,
    };
    this.cameras.set(key, camera);
    return camera;
  }

  private retire(camera: CameraPlayback): void {
    if (
      !camera.active &&
      !camera.lease.ownerPossible &&
      !camera.lease.hasViews &&
      this.cameras.get(camera.key) === camera
    ) {
      this.cameras.delete(camera.key);
      camera.viewer.clear();
    }
  }
  talk(hub: string, cameraId: string) {
    if (!['darwin', 'linux'].includes(process.platform)) return undefined;
    const port = nativeTalkPort(
      this.media,
      () => this.createViewer(hub),
      cameraId,
      () => this.windowActive(),
    );
    return {
      open: (signal: AbortSignal) => {
        const opening = port.open(AbortSignal.any([this.shutdown.signal, signal]));
        const finished = opening.then((session) => session.closed);
        this.talkJobs.add(finished);
        void finished.finally(() => this.talkJobs.delete(finished)).catch(() => undefined);
        return opening;
      },
    };
  }

  async *open(
    hub: string,
    id: string,
    signal: AbortSignal,
    onStatus?: PlaybackStatus,
    audio?: PlaybackAudioOptions,
  ) {
    if (!/^camera\.[a-z0-9_]+$/.test(id)) throw new Error('Invalid camera.');
    const scope = AbortSignal.any([this.shutdown.signal, signal]);
    scope.throwIfAborted();
    const key = `${hub}\0${id}`;
    let camera = this.cameras.get(key);
    while (camera?.active) {
      await waitForPlayback(camera.active.finished, scope);
      scope.throwIfAborted();
      camera = this.cameras.get(key);
    }
    camera ??= this.camera(hub, id);
    const frames = this.watch(camera, scope, onStatus, audio);
    // The promise executor captures the resolver synchronously before playback starts.
    let settle!: () => void;
    const finished = new Promise<void>((resolve) => {
      settle = resolve;
    });
    camera.active = { frames, finished, settle };
    this.cameras.set(key, camera);
    yield* frames;
  }

  async *openRecording(
    hub: string,
    eventId: string,
    signal: AbortSignal,
    options?: RecordingPlaybackOptions,
  ): AsyncGenerator<VideoFrame, void> {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(eventId)) {
      throw new Error('Invalid recording.');
    }
    const scope = AbortSignal.any([this.shutdown.signal, signal]);
    scope.throwIfAborted();
    const frames = this.record(hub, eventId, scope, options);
    this.recordings.add(frames);
    try {
      yield* frames;
    } finally {
      this.recordings.delete(frames);
    }
  }

  private recordingViewer(hub: string): Viewer {
    const existing = this.recordingViewers.get(hub);
    if (existing) return existing;
    const viewer = this.createViewer(hub);
    this.recordingViewers.set(hub, viewer);
    return viewer;
  }

  private async *record(
    hub: string,
    eventId: string,
    scope: AbortSignal,
    options?: RecordingPlaybackOptions,
  ): AsyncGenerator<VideoFrame, void> {
    const viewer = this.recordingViewer(hub);
    const mediaUrl =
      `haus-media://recordings/${eventId}/video` +
      (options?.original ? '?format=1&original=1' : '');
    const openedAt = performance.now();
    let firstFrame = true;
    const relay = await openPrefetchedRecordingRelay(
      (range, reqSignal) => viewer.media(mediaUrl, range, reqSignal),
      scope,
    );
    try {
      for await (const frame of decodeVideoFrames(this.media, {
        source: relay.url,
        startSeconds: options?.startSeconds,
        signal: scope,
        audio: options?.audio && {
          ...options.audio,
          output: options.audio.output ?? this.audioOutput,
        },
      })) {
        if (firstFrame) {
          firstFrame = false;
          desktopLog.info(
            `Camera recording first frame (${eventId}): ${Math.round(performance.now() - openedAt)}ms`,
          );
          options?.onStatus?.('playing');
        }
        yield frame;
      }
    } finally {
      await relay.close();
    }
  }

  async thumbnail(hub: string, id: string, signal: AbortSignal): Promise<string> {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
      throw new Error('Invalid recording.');
    const scope = AbortSignal.any([this.shutdown.signal, signal]);
    scope.throwIfAborted();
    const key = hub + '\0' + id,
      cached = this.thumbnails.get(key);
    if (cached) {
      this.thumbnails.delete(key);
      this.thumbnails.set(key, cached);
      return cached;
    }
    const viewer = this.createViewer(hub);
    try {
      const response = await viewer.media(
        `haus-media://recordings/${id}/thumbnail`,
        null,
        AbortSignal.any([this.shutdown.signal, signal]),
      );
      if (!response.ok || !response.headers.get('content-type')?.startsWith('image/jpeg')) {
        await response.body?.cancel();
        throw new Error('Thumbnail unavailable.');
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Thumbnail unavailable.');
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 2 * 1024 * 1024) throw new Error('Thumbnail too large.');
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      const image = 'data:image/jpeg;base64,' + Buffer.concat(chunks).toString('base64');
      scope.throwIfAborted();
      this.thumbnailBytes -= this.thumbnails.get(key)?.length ?? 0;
      this.thumbnails.set(key, image);
      this.thumbnailBytes += image.length;
      while (this.thumbnails.size > 64 || this.thumbnailBytes > 12 * 1024 * 1024) {
        const oldest = this.thumbnails.keys().next().value;
        if (oldest === undefined) break;
        this.thumbnailBytes -= this.thumbnails.get(oldest)?.length ?? 0;
        this.thumbnails.delete(oldest);
      }
      return image;
    } finally {
      viewer.clear();
    }
  }

  close(): Promise<void> {
    this.closing ??= this.stop().catch((error: unknown) => {
      // Preserve the original owners for a release retry; callers still receive the failure.
      this.closing = undefined;
      throw error;
    });
    return this.closing;
  }

  private async stop(): Promise<void> {
    this.shutdown.abort();
    this.thumbnails.clear();
    this.thumbnailBytes = 0;
    // Returning the generator also unwinds playback if a consumer paused after a frame.
    const stopping: { job: Promise<unknown>; camera?: CameraPlayback }[] = [];
    for (const camera of this.cameras.values()) {
      if (camera.active) stopping.push({ job: camera.active.frames.return(undefined), camera });
    }
    for (const frames of this.recordings) stopping.push({ job: frames.return(undefined) });
    for (const job of this.talkJobs) stopping.push({ job });
    const settled = await Promise.allSettled(stopping.map((entry) => entry.job));
    const failures = [...this.shutdownFailures];
    for (const [index, result] of settled.entries()) {
      if (
        result.status === 'rejected' &&
        !stopping[index]?.camera?.lease.releasePending &&
        result.reason !== this.shutdown.signal.reason &&
        !(result.reason instanceof Error && result.reason.name === 'AbortError')
      ) {
        this.shutdownFailures.push(result.reason);
        failures.push(result.reason);
      }
    }
    this.recordings.clear();
    for (const [hub, viewer] of this.recordingViewers) {
      try {
        viewer.clear();
        this.recordingViewers.delete(hub);
      } catch (error) {
        this.shutdownFailures.push(error);
        failures.push(error);
      }
    }
    for (const camera of this.cameras.values()) {
      try {
        await camera.lease.close();
      } catch (error) {
        failures.push(error);
        continue;
      }
      this.retire(camera);
    }
    if (failures.length)
      throw new AggregateError(failures, 'Camera shutdown could not be confirmed.');
  }

  private async *watch(
    camera: CameraPlayback,
    signal: AbortSignal,
    onStatus?: PlaybackStatus,
    audio?: PlaybackAudioOptions,
  ): AsyncGenerator<VideoFrame, void> {
    let restarts = 0;
    let hadFrames = false;
    const preExistingReleasePending = camera.lease.releasePending;
    try {
      for (;;) {
        signal.throwIfAborted();
        const openedAt = performance.now();
        let firstFrameAt: number | undefined;
        let returning = false;
        const preferHls =
          this.liveTransport === 'hls' ||
          (camera.nativeFailures >= 2 && performance.now() < camera.nativeRetryAt);
        try {
          for await (const frame of this.play(camera, signal, audio, preferHls)) {
            const now = performance.now();
            if (firstFrameAt === undefined) {
              firstFrameAt = now;
              hadFrames = true;
              desktopLog.info(
                `Camera live first frame (${camera.id}, ${preferHls ? 'hls' : 'mpegts'}): ${Math.round(now - openedAt)}ms`,
              );
              onStatus?.('playing');
            } else if (now - firstFrameAt >= STABLE_PLAYBACK_MS) {
              restarts = 0;
              if (!preferHls) camera.nativeFailures = 0;
            }
            returning = true;
            yield frame;
            returning = false;
          }
          throw new Error('The live camera stream ended.');
        } catch (error) {
          signal.throwIfAborted();
          if (returning) throw error;
          // A few pictures do not prove recovery. Keep the cooldown through tab changes.
          if (!preferHls && ++camera.nativeFailures >= 2)
            camera.nativeRetryAt = performance.now() + NATIVE_RETRY_MS;
          const detail = error instanceof Error ? error.message : 'Camera stream interrupted.';
          desktopLog.warnThrottled(
            `gpui-stream:${camera.id}`,
            `Camera stream recovering (${camera.id}): ${detail}`,
            15_000,
          );
          // The same owner must confirm cleanup before any new acquisition.
          if (camera.lease.releasePending) {
            try {
              await camera.lease.flush();
            } catch (flushError) {
              if (preExistingReleasePending && !hadFrames) throw flushError;
            }
          }
        }
        onStatus?.('reconnecting');
        await delay(computeReconnectDelayMs(restarts++, 1000, 30_000), undefined, { signal });
      }
    } finally {
      const active = camera.active;
      camera.active = undefined;
      try {
        this.retire(camera);
      } finally {
        active?.settle();
      }
    }
  }

  private async *play(
    camera: CameraPlayback,
    signal: AbortSignal,
    audio?: PlaybackAudioOptions,
    preferHls = false,
  ): AsyncGenerator<VideoFrame, void> {
    const { id, viewer } = camera;
    const lifetime = new AbortController();
    let scope = AbortSignal.any([lifetime.signal, signal]);
    let continuous = false;
    try {
      const warmed = await camera.lease.acquire(scope);
      scope = warmed.signal;
      const resolvedAudio = audio && { ...audio, output: audio.output ?? this.audioOutput };
      continuous = !preferHls && warmed.state.nativeStreamPath === `/api/cameras/${id}/live.ts`;
      scope.throwIfAborted();
      if (continuous) {
        const nativeHandled = yield* streamNativeLiveTransport({
          media: this.media,
          cameraId: id,
          readMedia: (url, range, requestSignal) => viewer.media(url, range, requestSignal),
          scope,
          audio: resolvedAudio,
        });
        if (nativeHandled) return;
      }
      const relay = await openLocalHlsRelay(
        (asset, requestSignal) =>
          viewer.media(`haus-media://streams/${id}/${asset}`, null, requestSignal),
        scope,
      );
      try {
        yield* decodeVideoFrames(this.media, {
          source: relay.url,
          live: true,
          hls: true,
          discardPreroll: false,
          audio: resolvedAudio,
          signal: scope,
        });
      } finally {
        await relay.close();
      }
    } finally {
      lifetime.abort();
      await camera.lease.flush();
    }
  }
}
