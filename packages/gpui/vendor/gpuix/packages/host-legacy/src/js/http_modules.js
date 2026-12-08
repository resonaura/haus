/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  const g = globalThis;
  const EventEmitter = g.__hausEventEmitter;
  const { netMod, tlsMod } = g.__hausNetModules;

  const HEADER_END = Buffer.from('\r\n\r\n', 'ascii');
  const CRLF = Buffer.from('\r\n', 'ascii');

  class Agent {
    constructor(options = {}) { this.options = options; this.sockets = {}; this.requests = {}; }
    createConnection(options, cb) {
      const tlsFlag = Boolean(options._isHttps || this._isHttps);
      return tlsFlag ? tlsMod.connect(options, cb) : netMod.connect(options, cb);
    }
    destroy() {}
  }

  class IncomingMessage extends EventEmitter {
    constructor(socket, statusCode, statusMessage, headers, method) {
      super();
      this.socket = socket;
      this.statusCode = statusCode;
      this.statusMessage = statusMessage;
      this.headers = headers;
      this.httpVersion = '1.1';
      this.complete = false;
      this._method = method;
      this._chunks = [];
      this._ended = false;
      this._waiters = [];
      this._paused = false;
    }
    _pushBody(buf) {
      if (this._waiters.length > 0 && !this._paused) {
        this._waiters.shift().resolve({ value: buf, done: false });
      } else if (!this._paused && this.listenerCount('data') > 0) {
        this.emit('data', buf);
      } else {
        this._chunks.push(buf);
      }
    }
    _finishBody() {
      if (this._ended) return;
      this._ended = true;
      this.complete = true;
      if (this._chunks.length === 0) {
        while (this._waiters.length > 0) this._waiters.shift().resolve({ value: undefined, done: true });
      }
      this.emit('end');
    }
    resume() {
      this._paused = false;
      queueMicrotask(() => {
        while (this._chunks.length > 0 && this.listenerCount('data') > 0) {
          this.emit('data', this._chunks.shift());
        }
      });
      return this;
    }
    pause() { this._paused = true; return this; }
    destroy() { this.socket?.destroy(); return this; }
    [Symbol.asyncIterator]() {
      const msg = this;
      return {
        next() {
          if (msg._chunks.length > 0) return Promise.resolve({ value: msg._chunks.shift(), done: false });
          if (msg._ended) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve, reject) => {
            msg._waiters.push({ resolve, reject });
          });
        },
        return() { msg.destroy(); return Promise.resolve({ value: undefined, done: true }); },
      };
    }
  }

  function parseHttpHead(rawAscii) {
    const lines = rawAscii.split('\r\n');
    const statusLine = lines.shift() || '';
    const m = /^HTTP\/\d+\.\d+\s+(\d{3})(?:\s+(.*))?$/.exec(statusLine);
    if (!m) throw new Error(`Invalid HTTP status line: ${statusLine}`);
    const statusCode = Number(m[1]);
    const statusMessage = m[2] || '';
    const headers = {};
    for (const line of lines) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const k = line.slice(0, colon).trim().toLowerCase();
      const v = line.slice(colon + 1).trim();
      if (k === 'set-cookie') {
        headers[k] = Array.isArray(headers[k]) ? [...headers[k], v] : [v];
      } else if (headers[k] !== undefined) {
        headers[k] = `${headers[k]}, ${v}`;
      } else {
        headers[k] = v;
      }
    }
    return { statusCode, statusMessage, headers };
  }

  class ClientRequest extends EventEmitter {
    constructor(isHttps, urlObj, opts, cb) {
      super();
      this._isHttps = isHttps;
      this._url = urlObj;
      this._opts = opts || {};
      this.method = String(opts?.method || 'GET').toUpperCase();
      this.path = (urlObj.pathname || '/') + (urlObj.search || '');
      this._headers = {};
      if (opts?.headers) {
        for (const [k, v] of Object.entries(opts.headers)) {
          if (v !== undefined) this._headers[k.toLowerCase()] = v;
        }
      }
      this._bodyChunks = [];
      this._ended = false;
      this._headSent = false;
      this._socket = null;
      this._destroyed = false;
      this._timeoutTimer = null;
      if (opts?.timeout) this.setTimeout(opts.timeout);
      if (typeof cb === 'function') this.once('response', cb);

      if (opts?.signal) {
        if (opts.signal.aborted) {
          queueMicrotask(() => this.destroy(opts.signal.reason || new Error('Request aborted')));
          return;
        }
        opts.signal.addEventListener('abort', () => this.destroy(opts.signal.reason || new Error('Request aborted')), { once: true });
      }
      queueMicrotask(() => { if (!this._destroyed) this._start(); });
    }

    setHeader(k, v) { this._headers[String(k).toLowerCase()] = v; }
    getHeader(k) { return this._headers[String(k).toLowerCase()]; }
    removeHeader(k) { delete this._headers[String(k).toLowerCase()]; }
    setTimeout(ms, cb) {
      if (this._timeoutTimer) { clearTimeout(this._timeoutTimer); this._timeoutTimer = null; }
      if (cb) this.once('timeout', cb);
      if (ms > 0) {
        this._timeoutTimer = setTimeout(() => { this.emit('timeout'); }, ms);
        this._timeoutTimer.unref?.();
      }
      return this;
    }

    write(chunk, enc, cb) {
      if (typeof enc === 'function') { cb = enc; enc = 'utf8'; }
      if (this._destroyed) return false;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc || 'utf8');
      if (this._headSent && this._socket) {
        if (this._useChunked) {
          if (buf.length > 0) {
            this._socket.write(`${buf.length.toString(16)}\r\n`);
            this._socket.write(buf);
            this._socket.write('\r\n', 'ascii', cb);
          } else cb?.();
        } else {
          this._socket.write(buf, undefined, cb);
        }
      } else {
        this._bodyChunks.push(buf);
        if (cb) queueMicrotask(cb);
      }
      return true;
    }

    end(chunk, enc, cb) {
      if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
      else if (typeof enc === 'function') { cb = enc; enc = 'utf8'; }
      if (chunk !== undefined) this.write(chunk, enc);
      this._ended = true;
      if (this._headSent && this._socket) {
        if (this._useChunked) this._socket.write('0\r\n\r\n', 'ascii', cb);
        else cb?.();
      } else if (cb) {
        this.once('_flushed', cb);
      }
      return this;
    }

    abort() {
      return this.destroy(new Error('Request aborted'));
    }

    destroy(err) {
      if (this._destroyed) return this;
      this._destroyed = true;
      if (this._timeoutTimer) { clearTimeout(this._timeoutTimer); this._timeoutTimer = null; }
      if (err) this.emit('error', err instanceof Error ? err : new Error(String(err)));
      this._socket?.destroy();
      this.emit('close');
      return this;
    }

    _start() {
      const host = (this._opts.hostname || this._opts.host || this._url.hostname).replace(/^\[|\]$/g, '');
      const port = Number(this._opts.port || this._url.port || (this._isHttps ? 443 : 80));
      const connOpts = {
        ...this._opts,
        host,
        port,
        _isHttps: this._isHttps,
        servername: this._opts.servername || (netMod.isIP(host) ? undefined : host),
      };
      const agent = this._opts.agent;
      const customCreate = typeof this._opts.createConnection === 'function' ? this._opts.createConnection : null;
      const attach = (err, sock) => {
        if (err) { this.destroy(err); return; }
        this._socket = sock;
        this._wireHttpProtocol(sock);
      };
      const dialer = customCreate || (agent && typeof agent.createConnection === 'function' ? agent.createConnection.bind(agent) : null);
      if (dialer) {
        let attached = false;
        const onceAttach = (err, sock) => {
          if (attached) return;
          attached = true;
          attach(err, sock);
        };
        const maybeSock = dialer(connOpts, onceAttach);
        if (maybeSock && !attached) {
          maybeSock.once(this._isHttps ? 'secureConnect' : 'connect', () => onceAttach(null, maybeSock));
          maybeSock.once('error', (e) => onceAttach(e));
        }
      } else {
        const sock = this._isHttps ? tlsMod.connect(connOpts) : netMod.connect(connOpts);
        sock.once(this._isHttps ? 'secureConnect' : 'connect', () => attach(null, sock));
        sock.once('error', (e) => attach(e));
      }
    }

    _wireHttpProtocol(sock) {
      if (this._destroyed) { sock.destroy(); return; }
      const isUpgrade = String(this._headers.connection || '').toLowerCase().includes('upgrade');
      if (!this._headers.host) {
        this._headers.host = this._url.host || `${this._opts.hostname || this._opts.host}`;
      }
      if (!isUpgrade && !this._headers.connection) this._headers.connection = 'close';

      const body = this._bodyChunks.length > 0 ? Buffer.concat(this._bodyChunks) : null;
      this._bodyChunks = [];
      this._useChunked = !this._ended && !this._headers['content-length'] && !isUpgrade && this.method !== 'GET' && this.method !== 'HEAD';
      if (this._ended && body && !this._headers['content-length']) {
        this._headers['content-length'] = String(body.length);
      } else if (this._useChunked) {
        this._headers['transfer-encoding'] = 'chunked';
      }

      const lines = [`${this.method} ${this.path} HTTP/1.1`];
      for (const [k, v] of Object.entries(this._headers)) {
        if (Array.isArray(v)) for (const item of v) lines.push(`${k}: ${item}`);
        else lines.push(`${k}: ${v}`);
      }
      sock.write(`${lines.join('\r\n')}\r\n\r\n`, 'utf8');
      this._headSent = true;
      if (body && body.length > 0) {
        if (this._useChunked) {
          sock.write(`${body.length.toString(16)}\r\n`);
          sock.write(body);
          sock.write('\r\n', 'ascii');
        } else {
          sock.write(body);
        }
      }
      if (this._ended) {
        if (this._useChunked) sock.write('0\r\n\r\n', 'ascii');
        this.emit('_flushed');
      }

      let rx = Buffer.alloc(0);
      let headerDone = false;
      let incoming = null;
      let isChunked = false;
      let remaining = -1;
      let noBody = false;

      const detach = () => {
        sock.off('data', onData);
        sock.off('end', onEnd);
        sock.off('error', onError);
        sock.off('close', onClose);
      };

      const feedBody = (data) => {
        if (!data || data.length === 0 || !incoming) return;
        if (noBody) return;
        if (isChunked) {
          rx = rx.length > 0 ? Buffer.concat([rx, data]) : data;
          for (;;) {
            const lineEnd = rx.indexOf(CRLF);
            if (lineEnd < 0) break;
            const sizeHex = rx.subarray(0, lineEnd).toString('ascii').split(';')[0].trim();
            const chunkLen = parseInt(sizeHex, 16);
            if (Number.isNaN(chunkLen)) { this.destroy(new Error('Invalid chunked encoding')); return; }
            if (chunkLen === 0) {
              if (rx.length >= lineEnd + 4) {
                incoming._finishBody();
                detach();
                sock.destroy();
              }
              break;
            }
            const totalNeed = lineEnd + 2 + chunkLen + 2;
            if (rx.length < totalNeed) break;
            incoming._pushBody(Buffer.from(rx.subarray(lineEnd + 2, lineEnd + 2 + chunkLen)));
            rx = Buffer.from(rx.subarray(totalNeed));
          }
          return;
        }
        if (remaining >= 0) {
          const take = Math.min(data.length, remaining);
          if (take > 0) incoming._pushBody(Buffer.from(data.subarray(0, take)));
          remaining -= take;
          if (remaining === 0) {
            incoming._finishBody();
            detach();
            sock.destroy();
          }
          return;
        }
        incoming._pushBody(data);
      };

      const onData = (chunk) => {
        if (this._destroyed) return;
        if (headerDone) { feedBody(chunk); return; }
        rx = rx.length > 0 ? Buffer.concat([rx, chunk]) : chunk;
        const idx = rx.indexOf(HEADER_END);
        if (idx < 0) return;

        const headRaw = rx.subarray(0, idx).toString('latin1');
        const rest = Buffer.from(rx.subarray(idx + 4));
        rx = Buffer.alloc(0);
        headerDone = true;

        let parsed;
        try { parsed = parseHttpHead(headRaw); }
        catch (err) { this.destroy(err); return; }

        if (parsed.statusCode === 101) {
          detach();
          if (this._timeoutTimer) { clearTimeout(this._timeoutTimer); this._timeoutTimer = null; }
          const res = new IncomingMessage(sock, parsed.statusCode, parsed.statusMessage, parsed.headers, this.method);
          this.emit('upgrade', res, sock, rest);
          return;
        }

        incoming = new IncomingMessage(sock, parsed.statusCode, parsed.statusMessage, parsed.headers, this.method);
        const te = String(parsed.headers['transfer-encoding'] || '').toLowerCase();
        const cl = parsed.headers['content-length'];
        isChunked = te.includes('chunked');
        remaining = cl !== undefined ? Number(cl) : -1;
        noBody = this.method === 'HEAD' || parsed.statusCode === 204 || parsed.statusCode === 205 || parsed.statusCode === 304 || remaining === 0;
        if (this._timeoutTimer) { clearTimeout(this._timeoutTimer); this._timeoutTimer = null; }
        this.emit('response', incoming);
        if (noBody) {
          incoming._finishBody();
          detach();
          sock.destroy();
          return;
        }
        if (rest.length > 0) feedBody(rest);
      };

      const onEnd = () => {
        if (incoming) incoming._finishBody();
        detach();
      };
      const onError = (err) => {
        if (!headerDone) this.destroy(err);
        else incoming?.emit('error', err);
      };
      const onClose = () => {
        if (!headerDone && !this._destroyed) this.destroy(new Error('socket hang up'));
        else if (incoming && !incoming._ended) incoming._finishBody();
      };

      sock.on('data', onData);
      sock.on('end', onEnd);
      sock.on('error', onError);
      sock.on('close', onClose);
    }
  }

  function makeHttpModule(isHttps) {
    class TypedAgent extends Agent { constructor(o) { super(o); this._isHttps = isHttps; } }
    const normalizeReqArgs = (urlOrOpts, optsOrCb, maybeCb) => {
      let urlObj; let opts; let cb;
      if (typeof urlOrOpts === 'string' || urlOrOpts instanceof URL) {
        urlObj = urlOrOpts instanceof URL ? urlOrOpts : new URL(urlOrOpts);
        if (typeof optsOrCb === 'function') { opts = {}; cb = optsOrCb; }
        else { opts = optsOrCb || {}; cb = maybeCb; }
      } else {
        opts = urlOrOpts || {};
        cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
        const proto = opts.protocol || (isHttps ? 'https:' : 'http:');
        const host = opts.hostname || opts.host || '127.0.0.1';
        const port = opts.port ? `:${opts.port}` : '';
        const path = opts.path || '/';
        urlObj = new URL(`${proto}//${host}${port}${path}`);
      }
      return { urlObj, opts, cb };
    };
    const request = (urlOrOpts, optsOrCb, maybeCb) => {
      const { urlObj, opts, cb } = normalizeReqArgs(urlOrOpts, optsOrCb, maybeCb);
      return new ClientRequest(isHttps, urlObj, opts, cb);
    };
    const get = (urlOrOpts, optsOrCb, maybeCb) => {
      const req = request(urlOrOpts, optsOrCb, maybeCb);
      req.end();
      return req;
    };
    return { Agent: TypedAgent, globalAgent: new TypedAgent(), ClientRequest, IncomingMessage, request, get };
  }

  g.__hausHttpModules = { httpMod: makeHttpModule(false), httpsMod: makeHttpModule(true) };
})();
