/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import { fetchMedia } from './media-fetch.js';
import { cameraLiveMedia } from './camera/live.js';
import { resilientMediaBody } from './media-body.js';
import { CameraTalkUpload } from './camera/talk.js';
import { RecordingPreparer } from './helper-recordings.js';
import {
  helperRequestBody,
  helperRequestTimeout,
  isPreparationPath,
  probePreviewPreheat,
} from './helper-request.js';
import {
  HelperOperationError,
  parseHelperJson,
  recordingSource,
  releaseSurfaceLeases,
  validateDesktopHelperRequest,
  requiresHelperAdministrator,
} from './helper-service-validation.js';
import type { HelperConnectionPort } from './hub/router.js';
import { isRecord } from './validation.js';
import { HelperLive } from './helper-live.js';
import type { NativeEvent } from './types.js';
import type { HostCameraAccessStore } from './ports.js';
import { CameraAccessClient } from './camera-access-client.js';
export {
  validateDesktopHelperRequest,
  validateHelperRequest,
  validateHubServiceRequest,
  type HelperRequest,
} from './helper-service-validation.js';
type HelperSurface = { url: string; cookie?: string; token?: string; expiresAt: number };
export class HausHelper {
  private mediaSources = new Map<string, { url: string; expiresAt: number }>();
  private mediaSourceSupported = true;
  private epoch = 0;
  private previewSupport?: { expiresAt: number; ready: Promise<boolean> };
  private warmOwner = randomUUID();
  private warmCameras = new Map<string, string>();
  private cameraViewers = new Map<
    string,
    { camera: string; viewerId: string; expiresAt: number }
  >();
  private connectionAbort = new AbortController();
  private readonly recordings = new RecordingPreparer({
    epoch: () => this.epoch,
    signal: () => this.connectionAbort.signal,
    fetch: (path, init, timeout) => this.fetch(path, init, timeout),
    forgetSource: (id) => void this.mediaSources.delete(id),
    markSourceUnsupported: () => {
      this.mediaSourceSupported = false;
    },
  });
  private readonly talk = new CameraTalkUpload((path, init, timeout) =>
    this.fetch(path, init, timeout),
  );
  startTalk(cameraId: unknown) {
    return this.talk.start(cameraId);
  }
  async snapshot(cameraId: unknown): Promise<Response> {
    if (typeof cameraId !== 'string' || !/^camera\.[a-z0-9_]+$/.test(cameraId))
      throw new Error('Invalid camera.');
    return this.fetch(`/api/cameras/${cameraId}/snapshot`, {}, 20000);
  }
  writeTalk(input: unknown) {
    return this.talk.write(input);
  }
  stopTalk() {
    this.talk.stop();
  }
  private surface?: HelperSurface;
  private surfaceRequest?: Promise<HelperSurface>;
  private live?: HelperLive;
  private direct?: CameraAccessClient;
  constructor(
    private connection: HelperConnectionPort,
    emit?: (event: NativeEvent) => void,
    store?: HostCameraAccessStore,
  ) {
    if (emit)
      this.live = new HelperLive(
        () => this.getSurface(),
        () => connection.serverUrl,
        (event) => {
          emit(event);
          if (event.type === 'helper-live' && event.topic === 'cameras') this.direct?.invalidate();
          if (event.type === 'helper-live' && !event.online) void this.direct?.poll();
        },
      );
    if (store)
      this.direct = new CameraAccessClient(
        () => connection.serverUrl,
        store,
        async (cameraId, clientId) => {
          const response = await this.fetch(
            '/api/camera-access',
            { method: 'POST', body: JSON.stringify({ cameraId, clientId }) },
            15000,
          );
          if (!response.ok) {
            await response.body?.cancel();
            throw Error('Independent camera access is not available.');
          }
          const text = await response.text();
          if (text.length > 100000) throw Error('Camera access response is too large.');
          return JSON.parse(text);
        },
        () => Boolean(this.live?.connected && connection.connected),
        (scope, sources) =>
          emit?.({
            type: 'helper-live',
            origin: 'nvr',
            scope,
            online: true,
            sources,
            topic: 'home',
          }),
        () => connection.credentialScope,
      );
  }
  resumeCameras() {
    this.live?.start();
    void this.direct?.resume().catch(() => {});
  }
  async availability() {
    if (this.connection.connected === false) return { installed: false };
    if (this.connection.isHub) {
      this.live?.start();
      return { installed: true, slug: 'haus-hub', state: 'started', hub: true };
    }
    const result = await this.connection.request<{ addons: { slug: string; state: string }[] }>({
      type: 'supervisor/api',
      endpoint: '/addons',
      method: 'get',
    });
    const matches = result.addons?.filter((i) => /^(?:[a-z0-9]+_)?haus-helper$/.test(i.slug)) ?? [];
    const addon = matches.find((item) => item.state === 'started') ?? matches[0];
    return addon ? { installed: true, slug: addon.slug, state: addon.state } : { installed: false };
  }
  async request(input: unknown, signal?: AbortSignal) {
    this.live?.start();
    const request = validateDesktopHelperRequest(input, Boolean(this.connection.isHub)),
      epoch = this.epoch,
      scope = this.connection.serverUrl;
    const match = /^\/api\/cameras\/(camera\.[a-z0-9_]+)\/(warm|viewer(?:\/close)?)$/.exec(
      request.path,
    );
    const operation =
      match?.[2] === 'viewer/close' ? 'close' : (match?.[2] as 'warm' | 'viewer' | undefined);
    if (this.direct && match && request.method === 'POST') {
      if (operation === 'viewer' || (operation === 'warm' && request.data?.active === true))
        void this.direct.prepare(match[1]).catch(() => {});
      if (
        (!this.connection.connected || this.direct.isPinned(match[1])) &&
        (await this.direct.available(match[1])) &&
        epoch === this.epoch
      )
        return this.direct.request(match[1], operation!, request.data ?? {}, scope);
    }
    try {
      return await this.performRequest(request, false, signal);
    } catch (error) {
      const permitted =
        !(error instanceof HelperOperationError) ||
        [
          'camera_nvr_required',
          'camera_nvr_session_unavailable',
          'service_temporarily_unavailable',
        ].includes(error.code);
      if (
        permitted &&
        epoch === this.epoch &&
        this.direct &&
        match &&
        request.method === 'POST' &&
        (!this.connection.connected || !this.live?.connected) &&
        (await this.direct.available(match[1]))
      )
        return this.direct.request(match[1], operation!, request.data ?? {}, scope);
      throw error;
    }
  }
  recoveryKit() {
    return this.performRequest({ method: 'POST', path: '/api/backups/recovery', data: {} }, true);
  }
  contextVersion() {
    return this.epoch;
  }
  private async performRequest(input: unknown, allowRecovery: boolean, signal?: AbortSignal) {
    const epoch = this.epoch;
    const request = validateDesktopHelperRequest(input, Boolean(this.connection.isHub));
    if (request.path === '/api/backups/recovery' && !allowRecovery)
      throw new Error('Save the recovery kit through the native export dialog.');
    if (requiresHelperAdministrator(request)) {
      const user = await this.connection.request<{ is_admin?: boolean }>({
        type: 'auth/current_user',
      });
      if (!user.is_admin)
        throw new Error('An administrator can manage recording nodes and backups.');
    }
    if (epoch !== this.epoch) throw new Error('The connected home changed.');
    if (request.path === '/api/availability') return this.availability();
    if (request.path.endsWith('/warm') && request.data?.preview === true && request.data.active) {
      if (!this.previewSupport || this.previewSupport.expiresAt < Date.now()) {
        this.previewSupport = {
          expiresAt: Date.now() + 60000,
          ready: probePreviewPreheat(() => this.fetch('/api/status')),
        };
      }
      if (!(await this.previewSupport.ready)) return { warm: false, reason: 'update_helper' };
      if (epoch !== this.epoch) throw new Error('The connected home changed.');
    }
    const viewer = /^\/api\/cameras\/(camera\.[a-z0-9_]+)\/viewer(\/close)?$/.exec(request.path);
    const viewerKey = viewer ? `${viewer[1]}:${request.data!.viewerId}` : undefined;
    if (viewer && !viewer[2]) {
      for (const [key, entry] of this.cameraViewers)
        if (entry.expiresAt < Date.now()) this.cameraViewers.delete(key);
      if (this.cameraViewers.size >= 128 && !this.cameraViewers.has(viewerKey!))
        throw new Error('Too many camera viewers are reconnecting. Try again shortly.');
      this.cameraViewers.set(viewerKey!, {
        camera: viewer[1],
        viewerId: String(request.data!.viewerId),
        expiresAt: Date.now() + 90000,
      });
    }

    const preparation = isPreparationPath(request.path);
    const perform = () => {
      const body = helperRequestBody(request, this.warmOwner);
      return this.fetch(
        request.path,
        {
          method: request.method,
          signal,
          ...(preparation ? { headers: { 'X-Haus-Async-Prepare': '1' } } : {}),
          ...(body !== undefined ? { body } : {}),
        },
        helperRequestTimeout(request.path, preparation),
      );
    };
    const repairMatch = /^\/api\/events\/([a-f0-9-]{36})\/repair$/.exec(request.path);
    if (repairMatch) {
      const result = await this.recordings.repair(repairMatch[1], perform);
      if (epoch !== this.epoch) throw new Error('The connected home changed.');
      return result.supported ? result.event : null;
    }
    const prepareMatch = /^\/api\/events\/([a-f0-9-]{36})\/prepare$/.exec(request.path);
    if (prepareMatch) {
      const result = await this.recordings.prepare(prepareMatch[1], perform);
      if (epoch !== this.epoch) throw new Error('The connected home changed.');
      if (!result.supported) throw new Error('Update Haus Hub to prepare camera recordings.');
      return result.event;
    }
    const response = await perform();
    const result = await parseHelperJson(response, () =>
      response.ok
        ? 'The recording service returned an unexpected response.'
        : 'The recording service is reconnecting. Try again shortly.',
    );
    if (epoch !== this.epoch) throw new Error('The connected home changed.');
    if (viewer?.[2] && response.ok) this.cameraViewers.delete(viewerKey!);
    if (request.path.endsWith('/warm') && response.ok) {
      const id = request.path.split('/')[3];
      const owner = this.warmOwner + (request.data?.preview === true ? '-preview' : '');
      const key = `${id}:${owner}`;
      if (request.data?.active) this.warmCameras.set(key, id);
      else this.warmCameras.delete(key);
    }
    if (response.status === 409 && request.path === '/api/preferences' && isRecord(result))
      return result;
    if (viewer && !viewer[2] && response.status === 404 && isRecord(result)) {
      if (result.error === 'not_found') throw new Error('helper_viewer_route_missing');
      if (result.error === 'camera_not_found') throw new Error('helper_camera_not_registered');
    }
    if (!response.ok)
      throw new HelperOperationError(
        isRecord(result) && typeof result.error === 'string'
          ? result.error
          : 'The recordings service is unavailable.',
      );
    return result;
  }
  async media(input: string, range: string | null, signal?: AbortSignal) {
    const epoch = this.epoch;
    const connectionSignal = this.connectionAbort.signal;
    const url = new URL(input);
    if (url.hostname === 'streams') {
      return cameraLiveMedia(url, this.warmOwner, this.fetch.bind(this), signal);
    }
    if (
      url.hostname !== 'recordings' ||
      !/^\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/(video|thumbnail)$/.test(url.pathname) ||
      !['', '?format=1', '?format=1&original=1'].includes(url.search) ||
      url.hash
    )
      throw new Error('Invalid recording address.');
    const original = url.search === '?format=1&original=1';
    if (range && !/^bytes=\d*-\d*$/.test(range)) throw new Error('Invalid recording range.');
    let response: Response | undefined;
    const sourceKey = url.pathname.split('/')[1];
    if (url.pathname.endsWith('/video') && !original) {
      const preparation = await this.recordings.prepare(sourceKey);
      if (!preparation.supported) this.mediaSourceSupported = false;
      if (signal?.aborted) throw new DOMException('Recording request cancelled.', 'AbortError');
    }
    if (url.pathname.endsWith('/video') && !original && this.mediaSourceSupported) {
      try {
        let source = this.mediaSources.get(sourceKey);
        if (!source || source.expiresAt < Date.now() + 15000) {
          const result = await this.fetch(`/api/events/${sourceKey}/source`, { signal }, 10000);
          if (result.status === 404) {
            this.mediaSourceSupported = false;
            await result.body?.cancel();
          } else if (result.ok) {
            const data = (await result.json()) as { source?: unknown };
            source = recordingSource(data.source) ?? { url: '', expiresAt: Date.now() + 60000 };
            if (this.mediaSources.size >= 16)
              this.mediaSources.delete(this.mediaSources.keys().next().value!);
            this.mediaSources.set(sourceKey, source);
          } else await result.body?.cancel();
        }
        if (epoch !== this.epoch) throw new Error('The connected home changed.');
        if (source?.url) {
          response = await fetchMedia(source.url, {
            headers: range ? { Range: range } : {},
            redirect: 'error',
            signal: AbortSignal.any([
              AbortSignal.timeout(600000),
              connectionSignal,
              ...(signal ? [signal] : []),
            ]),
          });
          if (![200, 206, 416].includes(response.status)) {
            await response.body?.cancel();
            response = undefined;
            this.mediaSources.delete(sourceKey);
          }
        }
      } catch {
        response = undefined;
      }
    }
    if (epoch !== this.epoch) throw new Error('The connected home changed.');
    const mediaPath = original ? `/api/events/${sourceKey}/original` : `/api/events${url.pathname}`;
    response ??= await this.fetch(
      mediaPath,
      {
        headers: range ? { Range: range } : {},
        signal,
      },
      600000,
    );
    const headers = new Headers();
    for (const key of [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'cache-control',
    ]) {
      const value = response.headers.get(key);
      if (value) headers.set(key, value);
    }
    if (url.pathname.endsWith('/video')) headers.set('Content-Type', 'video/mp4');
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Cache-Control', 'private, no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    const body = url.pathname.endsWith('/video')
      ? resilientMediaBody(
          response,
          (start, end, resumeSignal) => {
            if (epoch !== this.epoch) throw new Error('The connected home changed.');
            return this.fetch(
              mediaPath,
              { headers: { Range: `bytes=${start}-${end}` }, signal: resumeSignal },
              600000,
            );
          },
          AbortSignal.any([connectionSignal, ...(signal ? [signal] : [])]),
        )
      : response.body;
    return new Response(body, { status: response.status, headers });
  }
  private getSurface() {
    if (this.surface && (this.surface.expiresAt >= Date.now() || this.live?.connected))
      return Promise.resolve(this.surface);
    if (this.surfaceRequest) return this.surfaceRequest;
    const epoch = this.epoch;
    const task = (async () => {
      const availability = await this.availability();
      if (epoch !== this.epoch) throw new Error('The connected home changed.');
      if (!availability.installed || !availability.slug)
        throw new Error('Connect Haus Hub to record camera events.');
      if (availability.state !== 'started')
        throw new Error('Start Haus Hub to view your recordings.');
      const surface = {
        ...(await this.connection.addonSurface(availability.slug)),
        expiresAt: Date.now() + 180000,
      };
      if (epoch !== this.epoch) throw new Error('The connected home changed.');
      this.surface = surface;
      return surface;
    })().finally(() => {
      if (this.surfaceRequest === task) this.surfaceRequest = undefined;
    });
    this.surfaceRequest = task;
    return task;
  }
  private surfaceFor(signal: AbortSignal) {
    signal.throwIfAborted();
    return new Promise<HelperSurface>((resolve, reject) => {
      const aborted = () => reject(signal.reason);
      signal.addEventListener('abort', aborted, { once: true });
      void this.getSurface()
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', aborted));
    });
  }
  private async fetch(path: string, init: RequestInit = {}, timeout = 120000, streaming = false) {
    const epoch = this.epoch;
    // Renewal and a possible retry share the original deadline/cancellation.
    const signal = AbortSignal.any([
      ...(streaming ? [] : [AbortSignal.timeout(timeout)]),
      this.connectionAbort.signal,
      ...(init.signal ? [init.signal] : []),
    ]);
    const read = ['GET', 'HEAD'].includes(init.method ?? 'GET');
    for (let attempt = 0; ; attempt++) {
      const surface = await this.surfaceFor(signal);
      signal.throwIfAborted();
      if (epoch !== this.epoch) throw new Error('The connected home changed.');
      const requestMedia = streaming
        ? (url: string, init: RequestInit) => fetchMedia(url, init, timeout)
        : fetch;
      const response = await requestMedia(new URL(path.slice(1), surface.url).href, {
        ...init,
        headers: {
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
          'X-Haus-Client': '1',
          ...(surface.cookie ? { Cookie: `ingress_session=${surface.cookie}` } : {}),
          ...(surface.token ? { Authorization: `Bearer ${surface.token}` } : {}),
        },
        redirect: 'error',
        signal,
      });
      const denied = [401, 403].includes(response.status);
      // A structured helper error belongs to that operation. Only the ingress
      // gateway's own failure requires renewing its session before another read.
      const gateway =
        [502, 503, 504].includes(response.status) &&
        !/\bjson\b/i.test(response.headers.get('content-type') ?? '');
      if (denied || gateway) {
        // A late old-session failure must not discard another caller's renewal.
        if (this.surface === surface) this.surface = undefined;
        if (read && attempt === 0) {
          await response.body?.cancel();
          continue;
        }
      }
      if (denied) {
        await response.body?.cancel();
        throw new Error('Your recording session needs to reconnect.');
      }
      return response;
    }
  }
  clear() {
    this.direct?.clear();
    this.live?.stop();
    const surface = this.surface;
    if (surface)
      releaseSurfaceLeases(surface, this.warmCameras, this.cameraViewers.values(), this.warmOwner);
    this.cameraViewers.clear();
    this.warmCameras.clear();
    this.previewSupport = undefined;
    this.warmOwner = randomUUID();
    this.epoch++;
    this.connectionAbort.abort();
    this.connectionAbort = new AbortController();
    this.mediaSources.clear();
    this.recordings.clear();
    this.mediaSourceSupported = true;
    this.stopTalk();
    this.surface = undefined;
    this.surfaceRequest = undefined;
  }
}
