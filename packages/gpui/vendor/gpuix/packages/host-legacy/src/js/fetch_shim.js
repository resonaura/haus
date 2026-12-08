/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  const g = globalThis;
  const { httpMod, httpsMod } = g.__hausHttpModules;

  class Headers {
    constructor(init) {
      this._map = new Map();
      if (!init) return;
      if (init instanceof Headers) {
        for (const [k, v] of init._map.entries()) this._map.set(k, [...v]);
      } else if (Array.isArray(init)) {
        for (const [k, v] of init) this.append(k, v);
      } else if (typeof init === 'object') {
        for (const [k, v] of Object.entries(init)) {
          if (v !== undefined) this.set(k, v);
        }
      }
    }
    _norm(k) { return String(k).toLowerCase(); }
    get(k) { const a = this._map.get(this._norm(k)); return a ? a.join(', ') : null; }
    has(k) { return this._map.has(this._norm(k)); }
    set(k, v) { this._map.set(this._norm(k), [String(v)]); }
    append(k, v) {
      const key = this._norm(k);
      const a = this._map.get(key) || [];
      a.push(String(v));
      this._map.set(key, a);
    }
    delete(k) { this._map.delete(this._norm(k)); }
    forEach(cb, thisArg) { for (const [k, v] of this.entries()) cb.call(thisArg, v, k, this); }
    *entries() { for (const [k, v] of this._map.entries()) yield [k, v.join(', ')]; }
    *keys() { for (const k of this._map.keys()) yield k; }
    *values() { for (const v of this._map.values()) yield v.join(', '); }
    [Symbol.iterator]() { return this.entries(); }
  }

  class ReadableStream {
    constructor(underlyingSource = {}) {
      this._source = underlyingSource;
      this._queue = [];
      this._closed = false;
      this._errored = false;
      this._error = undefined;
      this._waiters = [];
      this._locked = false;
      this._pulling = false;
      this._controller = {
        enqueue: (chunk) => {
          if (this._closed || this._errored) return;
          const val = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
          if (this._waiters.length > 0) this._waiters.shift().resolve({ value: val, done: false });
          else this._queue.push(val);
        },
        close: () => {
          this._closed = true;
          while (this._waiters.length > 0) this._waiters.shift().resolve({ value: undefined, done: true });
        },
        error: (err) => {
          this._errored = true;
          this._error = err;
          while (this._waiters.length > 0) this._waiters.shift().reject(err);
        },
      };
      if (typeof underlyingSource.start === 'function') {
        Promise.resolve(underlyingSource.start(this._controller)).catch((e) => this._controller.error(e));
      }
    }
    get locked() { return this._locked; }
    async _pullIfNeeded() {
      if (this._pulling || this._closed || this._errored || this._queue.length > 0) return;
      if (typeof this._source.pull !== 'function') return;
      this._pulling = true;
      try { await this._source.pull(this._controller); }
      catch (err) { this._controller.error(err); }
      finally {
        this._pulling = false;
        if (this._waiters.length > 0 && !this._closed && !this._errored) {
          void this._pullIfNeeded();
        }
      }
    }
    getReader() {
      if (this._locked) throw new TypeError('ReadableStream is locked');
      this._locked = true;
      const stream = this;
      return {
        read() {
          if (stream._queue.length > 0) return Promise.resolve({ value: stream._queue.shift(), done: false });
          if (stream._errored) return Promise.reject(stream._error);
          if (stream._closed) return Promise.resolve({ value: undefined, done: true });
          const p = new Promise((resolve, reject) => stream._waiters.push({ resolve, reject }));
          void stream._pullIfNeeded();
          return p;
        },
        cancel(reason) { return stream.cancel(reason); },
        releaseLock() { stream._locked = false; },
      };
    }
    async cancel(reason) {
      this._closed = true;
      this._queue.length = 0;
      while (this._waiters.length > 0) this._waiters.shift().resolve({ value: undefined, done: true });
      if (typeof this._source.cancel === 'function') await this._source.cancel(reason);
    }
    [Symbol.asyncIterator]() {
      const reader = this.getReader();
      return {
        next: () => reader.read(),
        return: async () => { await reader.cancel(); return { value: undefined, done: true }; },
      };
    }
  }

  const toBodyStream = (body) => {
    if (body == null) return null;
    if (body instanceof ReadableStream) return body;
    const u8 = body instanceof Uint8Array ? body : typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(String(body));
    return new ReadableStream({
      start(controller) { controller.enqueue(u8); controller.close(); },
    });
  };

  class Request {
    constructor(input, init = {}) {
      const base = input instanceof Request ? input : null;
      this.url = base ? base.url : String(input instanceof URL ? input.href : input);
      this.method = String(init.method ?? base?.method ?? 'GET').toUpperCase();
      this.headers = new Headers(base?.headers);
      if (init.headers) {
        new Headers(init.headers).forEach((v, k) => this.headers.set(k, v));
      }
      this.signal = init.signal ?? base?.signal ?? new AbortController().signal;
      this.redirect = init.redirect ?? base?.redirect ?? 'follow';
      const rawBody = init.body !== undefined ? init.body : base?._rawBody;
      this._rawBody = rawBody;
      this.body = rawBody == null ? null : toBodyStream(rawBody);
    }
    clone() { return new Request(this); }
  }

  class Response {
    constructor(body = null, init = {}) {
      this.status = Number(init.status ?? 200);
      this.statusText = String(init.statusText ?? '');
      this.ok = this.status >= 200 && this.status < 300;
      this.headers = new Headers(init.headers);
      this.url = String(init.url ?? '');
      this.bodyUsed = false;
      this._raw = body;
      this.body = body == null ? null : toBodyStream(body);
    }
    async arrayBuffer() {
      const bytes = await this.bytes();
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    async bytes() {
      if (this.bodyUsed) throw new TypeError('Body already read');
      this.bodyUsed = true;
      if (!this.body) return new Uint8Array(0);
      const chunks = [];
      const reader = this.body.getReader();
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        chunks.push(next.value);
      }
      return Buffer.concat(chunks);
    }
    async text() {
      return Buffer.from(await this.bytes()).toString('utf8');
    }
    async json() {
      return JSON.parse(await this.text());
    }
    static json(data, init = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
      return new Response(JSON.stringify(data), { ...init, headers });
    }
    static error() {
      return new Response(null, { status: 0, statusText: '' });
    }
  }

  async function fetch(input, init) {
    const req = new Request(input, init);
    req.signal.throwIfAborted();
    let currentUrl = req.url;
    let redirects = 0;

    for (;;) {
      const url = new URL(currentUrl);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new TypeError(`Unsupported fetch protocol: ${url.protocol}`);
      }
      const mod = url.protocol === 'https:' ? httpsMod : httpMod;
      const headers = {};
      req.headers.forEach((v, k) => { headers[k] = v; });
      if (!headers['accept-encoding']) headers['accept-encoding'] = 'identity';

      const response = await new Promise((resolve, reject) => {
        const outgoing = mod.request(url, { method: req.method, headers, signal: req.signal }, (incoming) => {
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(incoming.headers)) {
            if (Array.isArray(v)) for (const part of v) resHeaders.append(k, part);
            else if (v !== undefined) resHeaders.set(k, v);
          }
          const status = incoming.statusCode ?? 500;
          const empty = req.method === 'HEAD' || status === 204 || status === 205 || status === 304;
          if (empty) incoming.resume();
          const iter = incoming[Symbol.asyncIterator]();
          const stream = new ReadableStream({
            async pull(controller) {
              try {
                const next = await iter.next();
                if (next.done) controller.close();
                else controller.enqueue(next.value);
              } catch (err) { controller.error(err); }
            },
            cancel() { incoming.destroy(); },
          });
          resolve(new Response(empty ? null : stream, {
            status,
            statusText: incoming.statusMessage,
            headers: resHeaders,
            url: currentUrl,
          }));
        });
        outgoing.on('error', reject);
        if (req.body && req.method !== 'GET' && req.method !== 'HEAD') {
          const reader = req.body.getReader();
          void (async () => {
            try {
              for (;;) {
                const part = await reader.read();
                if (part.done) break;
                outgoing.write(part.value);
              }
              outgoing.end();
            } catch (err) { outgoing.destroy(err); }
          })();
        } else {
          outgoing.end();
        }
      });

      if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
        if (req.redirect === 'error') throw new TypeError('Redirect disallowed');
        if (req.redirect === 'manual') return response;
        if (++redirects > 5) throw new TypeError('Too many redirects');
        currentUrl = new URL(response.headers.get('location'), currentUrl).href;
        continue;
      }
      return response;
    }
  }

  g.Headers = Headers;
  g.ReadableStream = ReadableStream;
  g.Request = Request;
  g.Response = Response;
  g.fetch = fetch;
})();
