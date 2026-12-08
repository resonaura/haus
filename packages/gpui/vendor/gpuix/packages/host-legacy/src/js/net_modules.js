/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  const g = globalThis;
  const netN = g.__hausNet;
  const EventEmitter = g.__hausEventEmitter;

  const sockets = new Map();
  const udpSockets = new Map();
  const dnsRequests = new Map();
  const childProcs = new Map();
  const activeRefs = new Set();

  const updateRefCount = () => {
    netN.setActiveRefCount(activeRefs.size);
  };
  const trackRef = (key, add) => {
    if (add) activeRefs.add(key);
    else activeRefs.delete(key);
    updateRefCount();
  };
  g.__hausRegisterChildProcess = (id, proc) => {
    childProcs.set(id, proc);
    trackRef(`c:${id}`, true);
  };

  const toU8 = (val, enc) => {
    if (val instanceof Uint8Array) return val;
    if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    return Buffer.from(String(val ?? ''), enc || 'utf8');
  };

  const isIP = (input) => {
    const s = String(input ?? '');
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(s)) {
      return s.split('.').every((n) => Number(n) >= 0 && Number(n) <= 255) ? 4 : 0;
    }
    if (s.includes(':') && /^[0-9a-fA-F:]+$/.test(s)) return 6;
    return 0;
  };

  class Socket extends EventEmitter {
    constructor() {
      super();
      this._id = 0;
      this._isTls = false;
      this._ref = true;
      this._paused = false;
      this._rxQueue = [];
      this._ended = false;
      this._iterWaiters = [];
      this._readableState = { endEmitted: false, ended: false, length: 0 };
      this._writableState = { finished: false, ended: false, errorEmitted: false };
      this.connecting = false;
      this.destroyed = false;
      this.writable = false;
      this.readable = false;
      this.authorized = false;
      this.authorizationError = null;
      this.localAddress = '';
      this.localPort = 0;
      this.remoteAddress = '';
      this.remotePort = 0;
      this._tlsInfo = null;
      this._timeoutTimer = null;
    }

    on(ev, fn) {
      super.on(ev, fn);
      if (ev === 'data') queueMicrotask(() => this._flushQueue());
      return this;
    }
    addListener(ev, fn) { return this.on(ev, fn); }

    read(n) {
      if (this._rxQueue.length === 0) return null;
      const all = Buffer.concat(this._rxQueue);
      if (n === undefined || n >= all.length) {
        this._rxQueue.length = 0;
        this._readableState.length = 0;
        return all;
      }
      const head = Buffer.from(all.subarray(0, n));
      this._rxQueue = [Buffer.from(all.subarray(n))];
      this._readableState.length = all.length - n;
      return head;
    }

    _flushQueue() {
      if (this._paused || this.listenerCount('data') === 0) return;
      while (this._rxQueue.length > 0 && !this._paused) {
        const chunk = this._rxQueue.shift();
        this._readableState.length = Math.max(0, this._readableState.length - chunk.length);
        if (this._iterWaiters.length > 0) {
          this._iterWaiters.shift().resolve({ value: chunk, done: false });
        } else {
          this.emit('data', chunk);
        }
      }
      if (this._ended && this._rxQueue.length === 0) {
        this._readableState.endEmitted = true;
        while (this._iterWaiters.length > 0) {
          this._iterWaiters.shift().resolve({ value: undefined, done: true });
        }
      }
    }

    _pushData(buf) {
      if (this._iterWaiters.length > 0 && !this._paused) {
        this._iterWaiters.shift().resolve({ value: buf, done: false });
        return;
      }
      if (!this._paused && this.listenerCount('data') > 0) {
        this.emit('data', buf);
      } else {
        this._rxQueue.push(buf);
        this._readableState.length += buf.length;
      }
    }

    unshift(chunk) {
      if (chunk == null) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;
      this._rxQueue.unshift(buf);
      this._readableState.length += buf.length;
      queueMicrotask(() => this._flushQueue());
    }

    connect(portOrOpts, hostOrCb, maybeCb) {
      let opts = {};
      let cb;
      if (typeof portOrOpts === 'object' && portOrOpts !== null) {
        opts = { ...portOrOpts };
        cb = typeof hostOrCb === 'function' ? hostOrCb : maybeCb;
      } else {
        opts.port = Number(portOrOpts);
        if (typeof hostOrCb === 'string') {
          opts.host = hostOrCb;
          cb = maybeCb;
        } else {
          opts.host = '127.0.0.1';
          cb = hostOrCb;
        }
      }
      const host = String(opts.host || '127.0.0.1').replace(/^\[|\]$/g, '');
      const port = Number(opts.port);
      this.connecting = true;
      this.remoteAddress = host;
      this.remotePort = port;
      if (cb) this.once('connect', cb);
      const id = netN.tcpConnect(host, port, opts.noDelay !== false);
      this._id = id;
      sockets.set(id, this);
      if (this._ref) trackRef(`s:${id}`, true);
      return this;
    }

    write(chunk, enc, cb) {
      if (typeof enc === 'function') { cb = enc; enc = 'utf8'; }
      if (!this._id || this.destroyed) {
        cb?.(new Error('Socket is closed'));
        return false;
      }
      const u8 = toU8(chunk, enc);
      const ok = netN.socketWrite(this._id, u8);
      if (cb) queueMicrotask(() => cb(ok ? null : new Error('Socket write failed')));
      return ok;
    }

    end(chunk, enc, cb) {
      if (typeof chunk === 'function') { cb = chunk; chunk = undefined; }
      else if (typeof enc === 'function') { cb = enc; enc = 'utf8'; }
      if (chunk !== undefined) this.write(chunk, enc);
      this.writable = false;
      if (this._id) netN.socketEnd(this._id);
      if (cb) queueMicrotask(() => cb());
      return this;
    }

    destroy(err) {
      if (this.destroyed) return this;
      this.destroyed = true;
      this.writable = false;
      this.readable = false;
      if (this._timeoutTimer) { clearTimeout(this._timeoutTimer); this._timeoutTimer = null; }
      if (err) {
        queueMicrotask(() => this.emit('error', err instanceof Error ? err : new Error(String(err))));
      }
      if (this._id) {
        trackRef(`s:${this._id}`, false);
        netN.socketDestroy(this._id);
      }
      return this;
    }

    pause() { this._paused = true; return this; }
    resume() { this._paused = false; queueMicrotask(() => this._flushQueue()); return this; }
    cork() {}
    uncork() {}
    setNoDelay(v = true) { if (this._id) netN.socketSetNoDelay(this._id, Boolean(v)); return this; }
    setKeepAlive(v = false) { if (this._id) netN.socketSetKeepAlive(this._id, Boolean(v)); return this; }
    setTimeout(ms, cb) {
      if (this._timeoutTimer) { clearTimeout(this._timeoutTimer); this._timeoutTimer = null; }
      if (cb) this.once('timeout', cb);
      if (ms > 0) {
        this._timeoutTimer = setTimeout(() => { this.emit('timeout'); }, ms);
        this._timeoutTimer.unref?.();
      }
      return this;
    }
    ref() { this._ref = true; if (this._id) trackRef(`s:${this._id}`, true); return this; }
    unref() { this._ref = false; if (this._id) trackRef(`s:${this._id}`, false); return this; }

    [Symbol.asyncIterator]() {
      const sock = this;
      return {
        next() {
          if (sock._rxQueue.length > 0) {
            return Promise.resolve({ value: sock._rxQueue.shift(), done: false });
          }
          if (sock._ended || sock.destroyed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise((resolve, reject) => {
            sock._iterWaiters.push({ resolve, reject });
          });
        },
        return() {
          sock.destroy();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    }
  }

  class TLSSocket extends Socket {
    constructor() {
      super();
      this._isTls = true;
      this.encrypted = true;
    }
    getProtocol() { return this._tlsInfo?.protocol || null; }
    getEphemeralKeyInfo() {
      const name = this._tlsInfo?.kxGroup;
      return name ? { type: name.includes('MLKEM') ? 'KEM' : 'ECDH', name, size: 256 } : null;
    }
    getPeerCertificate() {
      const t = this._tlsInfo;
      if (!t || !t.fingerprint256) return {};
      return {
        fingerprint256: t.fingerprint256,
        raw: t.rawBase64 ? Buffer.from(t.rawBase64, 'base64') : undefined,
        subject: t.subjectCn ? { CN: t.subjectCn } : {},
      };
    }
    isSessionReused() { return Boolean(this._tlsInfo?.resumed); }
  }

  const normalizeCa = (ca) => {
    if (!ca) return null;
    if (Array.isArray(ca)) return ca.map((c) => (Buffer.isBuffer(c) ? c.toString('utf8') : String(c))).join('\n');
    return Buffer.isBuffer(ca) || ca instanceof Uint8Array ? Buffer.from(ca).toString('utf8') : String(ca);
  };

  const SUPPORTED_GROUPS = new Set(['X25519MLKEM768', 'X25519', 'prime256v1', 'secp256r1', 'secp384r1']);
  const createSecureContext = (opts = {}) => {
    if (opts.ecdhCurve) {
      const parts = String(opts.ecdhCurve).split(':').map((s) => s.trim()).filter(Boolean);
      for (const p of parts) {
        if (!SUPPORTED_GROUPS.has(p)) throw new Error(`Unsupported ecdhCurve: ${p}`);
      }
    }
    return { ...opts };
  };

  const checkServerIdentity = () => undefined;

  const loadExtraCa = () => {
    const p = g.process?.env?.NODE_EXTRA_CA_CERTS;
    if (!p) return null;
    try {
      const fsN = g.__hausFs;
      return fsN?.exists(p) ? Buffer.from(fsN.readFile(p)).toString('utf8') : null;
    } catch { return null; }
  };

  const connectTls = (opts, cb) => {
    const sock = new TLSSocket();
    if (typeof cb === 'function') sock.once('secureConnect', cb);
    const host = String(opts.host || '127.0.0.1').replace(/^\[|\]$/g, '');
    const port = Number(opts.port || 443);
    sock.connecting = true;
    sock.remoteAddress = host;
    sock.remotePort = port;
    const ca = normalizeCa(opts.ca);
    const payload = {
      host,
      port,
      servername: opts.servername || (isIP(host) ? null : host),
      ca,
      extraCa: ca ? null : loadExtraCa(),
      rejectUnauthorized: opts.rejectUnauthorized !== false,
      minVersion: opts.minVersion || null,
      maxVersion: opts.maxVersion || null,
      ecdhCurve: opts.ecdhCurve || null,
      noTicket: opts.session === undefined,
      noDelay: opts.noDelay !== false,
    };
    const id = netN.tlsConnect(JSON.stringify(payload));
    sock._id = id;
    sockets.set(id, sock);
    trackRef(`s:${id}`, true);
    return sock;
  };

  const netMod = {
    Socket,
    connect: (...a) => new Socket().connect(...a),
    createConnection: (...a) => new Socket().connect(...a),
    createServer() { throw new Error('net.createServer is unavailable in legacy client'); },
    isIP,
    isIPv4: (s) => isIP(s) === 4,
    isIPv6: (s) => isIP(s) === 6,
  };

  const tlsMod = {
    TLSSocket,
    connect: connectTls,
    createSecureContext,
    checkServerIdentity,
    DEFAULT_ECDH_CURVE: 'X25519MLKEM768',
    rootCertificates: [],
  };

  g.__hausNetModules = {
    netMod,
    tlsMod,
    _internal: { trackRef, sockets, udpSockets, dnsRequests, childProcs, toU8 },
  };
})();
