/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { protocol } from 'electron';
import { CameraWarmLease, parseCameraWarmStatus } from '@haus/core/transport';
import type { HausHelper } from '@haus/host/helper';
import { desktopLog } from '@haus/host/logging/logger';

const CAMERA_ID_RE = /^camera\.[a-z0-9_]+$/;
const RECORDING_ID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const STREAM_ASSET_RE = /^(?:index\.m3u8|[a-zA-Z0-9._-]+\.(?:m3u8|ts|m4s|mp4))$/;

export function registerHausMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'haus-media',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function validateHausMediaRequestUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'haus-media:') return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (parsed.hostname === 'streams' && segments.length === 2) {
    const [cameraId, asset] = segments;
    if (CAMERA_ID_RE.test(cameraId) && STREAM_ASSET_RE.test(asset)) {
      return `haus-media://streams/${cameraId}/${asset}`;
    }
    return null;
  }
  if (parsed.hostname === 'recordings' && segments.length === 2) {
    const [eventId, kind] = segments;
    if (!RECORDING_ID_RE.test(eventId)) return null;
    if (kind === 'thumbnail') return `haus-media://recordings/${eventId}/thumbnail`;
    if (kind === 'video') {
      const original = parsed.searchParams.get('original') === '1';
      return `haus-media://recordings/${eventId}/video${original ? '?format=1&original=1' : ''}`;
    }
  }
  return null;
}

interface WarmEntry {
  readonly hub: string;
  readonly cameraId: string;
  readonly viewer: HausHelper;
  readonly lease: CameraWarmLease;
  readonly activeLeases: Map<string, () => void>;
}

/** Owns `haus-media://` authenticated streaming, camera warm leases, and talkback uploads for Electron. */
export class ElectronMediaBridge {
  private readonly warms = new Map<string, WarmEntry>();
  private readonly mediaViewers = new Map<string, HausHelper>();
  private activeTalk?: { readonly viewer: HausHelper; readonly ready: Promise<void> };
  private registered = false;

  constructor(
    private readonly getActiveHubUrl: () => string | undefined,
    private readonly createViewer: (hub: string) => HausHelper,
    private readonly isWindowActive: () => boolean,
  ) {}

  installProtocol(): void {
    if (this.registered) return;
    this.registered = true;
    protocol.handle('haus-media', async (request) => {
      const normalized = validateHausMediaRequestUrl(request.url);
      if (!normalized) return new Response('Invalid media path.', { status: 400 });
      const hub = this.getActiveHubUrl();
      if (!hub) return new Response('Not connected to a Haus Hub.', { status: 503 });
      try {
        const viewer = this.mediaViewerFor(hub);
        const range = request.headers.get('range');
        return await viewer.media(normalized, range, request.signal);
      } catch (error) {
        desktopLog.warnThrottled(
          'electron-media-protocol',
          'Media protocol fetch failed',
          10_000,
          error,
        );
        return new Response('Media unavailable.', { status: 502 });
      }
    });
  }

  async warm(
    hub: string,
    cameraId: string,
    action: 'hold' | 'prewarm' | 'release',
    leaseId: string,
  ): Promise<void> {
    if (!CAMERA_ID_RE.test(cameraId)) throw new Error('Invalid camera.');
    const key = `${hub}\0${cameraId}`;
    if (action === 'release') {
      const existing = this.warms.get(key);
      const stop = existing?.activeLeases.get(leaseId);
      if (existing && stop) {
        existing.activeLeases.delete(leaseId);
        stop();
      }
      return;
    }

    let entry = this.warms.get(key);
    if (!entry) {
      const viewer = this.createViewer(hub);
      const lease = new CameraWarmLease(
        {
          touch: async (active, signal) => {
            const status = parseCameraWarmStatus(
              await viewer.request(
                { method: 'POST', path: `/api/cameras/${cameraId}/warm`, data: { active } },
                signal,
              ),
            );
            if (
              active &&
              (!status.warm || status.streamPath !== `/api/cameras/${cameraId}/live/index.m3u8`)
            ) {
              throw new Error('Haus Hub did not provide an HLS camera stream.');
            }
            return status;
          },
        },
        {
          canRetain: () => this.isWindowActive(),
          onError: () => desktopLog.warn(`Electron camera warm lease recovery (${cameraId}).`),
          onIdle: () => {
            const current = this.warms.get(key);
            if (current && current === entry && current.activeLeases.size === 0) {
              this.warms.delete(key);
              current.viewer.clear();
            }
          },
        },
      );
      entry = { hub, cameraId, viewer, lease, activeLeases: new Map() };
      this.warms.set(key, entry);
    }

    const prevStop = entry.activeLeases.get(leaseId);
    if (prevStop) {
      entry.activeLeases.delete(leaseId);
      prevStop();
    }
    const controller = new AbortController();
    const stop =
      action === 'prewarm'
        ? entry.lease.prewarm(controller.signal)
        : entry.lease.hold(controller.signal);
    entry.activeLeases.set(leaseId, () => {
      controller.abort();
      stop();
    });
    if (action === 'hold') {
      const acquired = await entry.lease.acquire(controller.signal);
      // Keep the warm owner alive until released via `hold` + retention.
      void acquired;
    }
  }

  async startTalk(hub: string, cameraId: string): Promise<void> {
    if (!CAMERA_ID_RE.test(cameraId)) throw new Error('Invalid camera.');
    if (!this.isWindowActive()) throw new Error('Activate the Haus window to use the microphone.');
    await this.stopTalk();
    const viewer = this.createViewer(hub);
    const ready = viewer.startTalk(cameraId);
    this.activeTalk = { viewer, ready };
    try {
      await ready;
    } catch (error) {
      await this.stopTalk();
      throw error;
    }
  }

  async writeTalk(bytes: Uint8Array): Promise<void> {
    if (!this.activeTalk) return;
    await this.activeTalk.viewer.writeTalk(bytes);
  }

  async stopTalk(): Promise<void> {
    const current = this.activeTalk;
    this.activeTalk = undefined;
    if (!current) return;
    current.viewer.stopTalk();
    await current.ready.catch(() => undefined);
    current.viewer.clear();
  }

  async close(): Promise<void> {
    await this.stopTalk();
    const closing = [...this.warms.values()].map(async (entry) => {
      for (const stop of entry.activeLeases.values()) stop();
      entry.activeLeases.clear();
      await entry.lease.close().catch(() => undefined);
      entry.viewer.clear();
    });
    this.warms.clear();
    await Promise.allSettled(closing);
    for (const viewer of this.mediaViewers.values()) viewer.clear();
    this.mediaViewers.clear();
    if (this.registered) {
      protocol.unhandle('haus-media');
      this.registered = false;
    }
  }

  private mediaViewerFor(hub: string): HausHelper {
    const existing = this.mediaViewers.get(hub);
    if (existing) return existing;
    const created = this.createViewer(hub);
    this.mediaViewers.set(hub, created);
    return created;
  }
}
