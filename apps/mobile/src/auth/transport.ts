/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { requireOptionalNativeModule } from 'expo';
import type { LiveSocketLike, OpenLiveSocket } from '@haus/client/session';

interface PinnedModule {
  request(
    url: string,
    pin: string,
    method: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<{ status: number; body: string; etag: string }>;
  open(
    url: string,
    pin: string,
    headers: Readonly<Record<string, string>>,
    id: number,
  ): Promise<void>;
  close(id: number): Promise<void>;
  addListener(
    event: 'live',
    fn: (event: { id: number; kind: string; data: string }) => void,
  ): { remove(): void };
}
let sequence = 0;
export function mobileTransport(origin: string, pin: string) {
  const native = requireOptionalNativeModule<PinnedModule>('HausHub');
  if (
    !native ||
    !/^[0-9a-f]{64}$/.test(pin) ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin
  )
    throw new Error('embedded_pin_unavailable');
  const waiting: Array<() => void> = [];
  let active = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (
      typeof input !== 'string' ||
      new URL(input).origin !== origin ||
      !input.startsWith(origin + '/api/')
    )
      throw new Error('embedded_origin_changed');
    if (init?.signal?.aborted) throw new Error('request_cancelled');
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    if (init?.body != null && typeof init.body !== 'string') throw new Error('unsupported_body');
    if (active >= 2) {
      if (waiting.length >= 12) throw new Error('embedded_client_busy');
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else active++;
    try {
      if (init?.signal?.aborted) throw new Error('request_cancelled');
      const response = await native.request(
        input,
        pin,
        init?.method ?? 'GET',
        headers,
        init?.body ?? '',
      );
      return new Response(response.body || null, {
        status: response.status,
        headers: response.etag ? { etag: response.etag } : {},
      });
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
  const open: OpenLiveSocket = (url, headers) => {
    if (url !== origin.replace(/^https:/, 'wss:') + '/api/live')
      throw new Error('embedded_origin_changed');
    const id = ++sequence;
    let closed = false;
    const socket: LiveSocketLike = {
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      close() {
        if (closed) return;
        closed = true;
        sub.remove();
        void native.close(id).catch(() => socket.onerror?.());
      },
    };
    const sub = native.addListener('live', (event) => {
      if (closed || event.id !== id) return;
      if (event.kind === 'open') socket.onopen?.();
      else if (event.kind === 'message') socket.onmessage?.({ data: event.data });
      else socket.onclose?.();
    });
    void native.open(url, pin, headers, id).catch(() => socket.onerror?.());
    return socket;
  };
  return { fetch, open };
}
