/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { orderClusterCandidateUrls } from '@haus/core/pairing';
import type { MobileHubSessionManager } from '../auth/hub-session.js';
import { toBase64 } from '../storage/base64.js';

export type MobileHubSessionPort = Pick<
  MobileHubSessionManager,
  'bearer' | 'getSession' | 'reconnect' | 'logout'
> &
  Partial<Pick<MobileHubSessionManager, 'pinned' | 'status'>>;

export type MobileHubFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<
  Pick<Response, 'ok' | 'status' | 'json'> & Partial<Pick<Response, 'headers' | 'arrayBuffer'>>
>;

type Init = { method?: string; body?: unknown; signal?: AbortSignal };

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

/** One authenticated request, tried at every address of the cluster when it changes nothing. */
export function createHubApi(manager: MobileHubSessionPort, send: MobileHubFetch) {
  const { pinned } = manager;
  const sessionId = manager.getSession()?.sessionId;
  const request = async (
    path: string,
    { method = 'GET', body, signal }: Init,
    headers: Record<string, string>,
    retry: boolean,
  ): Promise<Awaited<ReturnType<MobileHubFetch>>> => {
    const active = manager.bearer();
    if (!active) throw new Error('offline');
    const reads = method === 'GET';
    let failure: unknown = new Error('offline');
    for (const base of orderClusterCandidateUrls(active.url, active.clusterUrls)) {
      let response: Awaited<ReturnType<MobileHubFetch>>;
      try {
        response = await send(`${base}${path}`, {
          method,
          headers: {
            authorization: `Bearer ${active.token}`,
            ...headers,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        // The hub may have acted on a command before the link broke. Only reads go elsewhere.
        if (!reads) throw error;
        signal?.throwIfAborted();
        failure = error;
        continue;
      }
      if (response.status === 401 && retry && (await manager.reconnect())) {
        if (pinned && manager.getSession()?.sessionId !== sessionId)
          throw new Error('session_changed');
        // A refused request was not carried out, so sending it with the new token is safe.
        return request(path, { method, body, signal }, headers, false);
      }
      return response;
    }
    throw failure;
  };
  return {
    request,
    /** Where the system's own player reads a video, and what it has to say to be let in. */
    video(path: string): { readonly src: string; readonly headers: Record<string, string> } | null {
      const active = manager.bearer();
      return active
        ? { src: `${active.url}${path}`, headers: { authorization: `Bearer ${active.token}` } }
        : null;
    },
    /** A picture as a data address, or nothing when the answer is not one. */
    async image(path: string, signal?: AbortSignal): Promise<string | null> {
      const response = await request(path, { signal }, {}, true);
      const type = response.headers?.get('content-type')?.split(';')[0] ?? '';
      if (!response.ok || !response.arrayBuffer || !/^image\/(jpeg|png|webp)$/.test(type))
        return null;
      return `data:${type};base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`;
    },
    async json(path: string, init: Init = {}): Promise<unknown> {
      const response = await request(path, init, {}, true);
      if (response.status === 204) return null;
      if (response.ok) return response.json();
      const detail = await response.json().catch(() => undefined);
      throw Object.assign(httpError(response.status), { detail });
    },
  };
}
