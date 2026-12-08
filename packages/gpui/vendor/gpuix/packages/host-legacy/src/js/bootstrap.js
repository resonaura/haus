/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  const g = globalThis;
  const host = g.__hausHost;
  const osNative = g.__hausOs;
  const cryptoNative = g.__hausCrypto;

  g.global = g;
  g.self = g;
  g.navigator = {
    userAgent: 'HausLegacy/1.0 (Windows NT 5.1)',
    platform: 'Win32',
    language: 'en-US',
    languages: ['en-US'],
    hardwareConcurrency: osNative.cpuCount() || 1,
    onLine: true,
  };

  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_REV = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) B64_REV[B64.charCodeAt(i)] = i;
  B64_REV[45] = 62; // '-'
  B64_REV[95] = 63; // '_'

  function utf8Encode(str) {
    const s = String(str);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let cp = s.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
          i++;
        }
      }
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return new Uint8Array(out);
  }

  function utf8Decode(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || 0);
    let out = '';
    for (let i = 0; i < u8.length;) {
      const b0 = u8[i++];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
      } else if ((b0 & 0xe0) === 0xc0 && i < u8.length) {
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (u8[i++] & 0x3f));
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < u8.length) {
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((u8[i++] & 0x3f) << 6) | (u8[i++] & 0x3f));
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < u8.length) {
        const cp = (((b0 & 0x07) << 18) | ((u8[i++] & 0x3f) << 12) | ((u8[i++] & 0x3f) << 6) | (u8[i++] & 0x3f)) - 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      } else {
        out += '\uFFFD';
      }
    }
    return out;
  }

  function base64Encode(u8, urlSafe) {
    let out = '';
    for (let i = 0; i < u8.length; i += 3) {
      const a = u8[i], b = i + 1 < u8.length ? u8[i + 1] : 0, c = i + 2 < u8.length ? u8[i + 2] : 0;
      const t = (a << 16) | (b << 8) | c;
      out += B64[(t >> 18) & 63] + B64[(t >> 12) & 63] + (i + 1 < u8.length ? B64[(t >> 6) & 63] : '=') + (i + 2 < u8.length ? B64[t & 63] : '=');
    }
    return urlSafe ? out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : out;
  }

  function base64Decode(str) {
    const clean = String(str).replace(/[\s=]+/g, '');
    const out = new Uint8Array((clean.length * 3) >> 2);
    let p = 0;
    for (let i = 0; i < clean.length; i += 4) {
      const c0 = B64_REV[clean.charCodeAt(i) & 127] & 63;
      const c1 = i + 1 < clean.length ? B64_REV[clean.charCodeAt(i + 1) & 127] & 63 : 0;
      const c2 = i + 2 < clean.length ? B64_REV[clean.charCodeAt(i + 2) & 127] : -1;
      const c3 = i + 3 < clean.length ? B64_REV[clean.charCodeAt(i + 3) & 127] : -1;
      out[p++] = (c0 << 2) | (c1 >> 4);
      if (c2 >= 0) out[p++] = ((c1 & 15) << 4) | (c2 >> 2);
      if (c3 >= 0) out[p++] = ((c2 & 3) << 6) | c3;
    }
    return out.subarray(0, p);
  }

  function hexEncode(u8) {
    let out = '';
    for (let i = 0; i < u8.length; i++) out += u8[i].toString(16).padStart(2, '0');
    return out;
  }

  function hexDecode(str) {
    const clean = String(str).trim();
    const out = new Uint8Array(clean.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
    return out;
  }

  class TextEncoder {
    constructor() { this.encoding = 'utf-8'; }
    encode(input = '') { return utf8Encode(input); }
    encodeInto(src, dest) {
      const bytes = utf8Encode(src);
      const written = Math.min(bytes.length, dest.length);
      dest.set(bytes.subarray(0, written));
      return { read: src.length, written };
    }
  }

  class TextDecoder {
    constructor(label = 'utf-8') { this.encoding = String(label).toLowerCase(); }
    decode(input) { return input ? utf8Decode(input) : ''; }
  }
  g.TextEncoder = TextEncoder;
  g.TextDecoder = TextDecoder;
  g.btoa = (s) => {
    const str = String(s);
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) bytes[i] = str.charCodeAt(i) & 0xff;
    return base64Encode(bytes, false);
  };
  g.atob = (s) => {
    const bytes = base64Decode(s);
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  };

  class Buffer extends Uint8Array {
    static get [Symbol.species]() { return Buffer; }
    static isBuffer(obj) { return obj instanceof Buffer || (obj instanceof Uint8Array && obj._isBuffer === true); }
    static alloc(size, fill, enc) {
      const b = new Buffer(Math.max(0, size | 0));
      if (fill !== undefined) b.fill(typeof fill === 'string' ? Buffer.from(fill, enc)[0] || 0 : fill);
      return b;
    }
    static allocUnsafe(size) { return new Buffer(Math.max(0, size | 0)); }
    static allocUnsafeSlow(size) { return new Buffer(Math.max(0, size | 0)); }
    static byteLength(val, enc = 'utf8') {
      if (typeof val === 'string') return Buffer.from(val, enc).length;
      return val && typeof val.byteLength === 'number' ? val.byteLength : 0;
    }
    static from(val, encOrOff, len) {
      if (typeof val === 'string') {
        const enc = String(encOrOff || 'utf8').toLowerCase();
        if (enc === 'base64' || enc === 'base64url') return new Buffer(base64Decode(val));
        if (enc === 'hex') return new Buffer(hexDecode(val));
        if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
          const out = new Buffer(val.length);
          for (let i = 0; i < val.length; i++) out[i] = val.charCodeAt(i) & 0xff;
          return out;
        }
        return new Buffer(utf8Encode(val));
      }
      if (val instanceof ArrayBuffer) {
        const off = encOrOff || 0;
        const l = len !== undefined ? len : val.byteLength - off;
        return new Buffer(new Uint8Array(val, off, l));
      }
      if (ArrayBuffer.isView(val)) {
        return new Buffer(new Uint8Array(val.buffer, val.byteOffset, val.byteLength));
      }
      if (Array.isArray(val)) return new Buffer(val);
      return new Buffer(0);
    }
    static concat(list, totalLength) {
      const total = totalLength !== undefined ? totalLength : list.reduce((a, b) => a + b.length, 0);
      const out = new Buffer(total);
      let off = 0;
      for (const item of list) {
        const u8 = item instanceof Uint8Array ? item : Buffer.from(item);
        const take = Math.min(u8.length, total - off);
        if (take <= 0) continue;
        out.set(u8.subarray(0, take), off);
        off += take;
      }
      return out;
    }
    toString(encoding = 'utf8', start = 0, end = this.length) {
      const slice = start === 0 && end === this.length ? this : this.subarray(start, end);
      const enc = String(encoding).toLowerCase();
      if (enc === 'base64') return base64Encode(slice, false);
      if (enc === 'base64url') return base64Encode(slice, true);
      if (enc === 'hex') return hexEncode(slice);
      if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
        let s = '';
        for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
        return s;
      }
      return utf8Decode(slice);
    }
    equals(other) {
      if (!other || other.length !== this.length) return false;
      for (let i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
      return true;
    }
    copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
      const slice = this.subarray(sourceStart, sourceEnd);
      const len = Math.min(slice.length, target.length - targetStart);
      if (len > 0) target.set(slice.subarray(0, len), targetStart);
      return Math.max(0, len);
    }
    writeUInt8(val, off = 0) { this[off] = val & 0xff; return off + 1; }
    readUInt8(off = 0) { return this[off]; }
    writeUInt16BE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setUint16(off, val & 0xffff, false); return off + 2; }
    readUInt16BE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint16(off, false); }
    writeUInt32BE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(off, val >>> 0, false); return off + 4; }
    readUInt32BE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(off, false); }
    writeUIntBE(val, off, len) { let v = BigInt(val); for (let i = len - 1; i >= 0; i--) { this[off + i] = Number(v & 0xffn); v >>= 8n; } return off + len; }
    writeBigUInt64BE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setBigUint64(off, BigInt(val), false); return off + 8; }
    readBigUInt64BE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getBigUint64(off, false); }
    writeUInt16LE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setUint16(off, val & 0xffff, true); return off + 2; }
    readUInt16LE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint16(off, true); }
    writeInt32LE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setInt32(off, val, true); return off + 4; }
    writeUInt32LE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setUint32(off, val >>> 0, true); return off + 4; }
    writeBigUInt64LE(val, off = 0) { new DataView(this.buffer, this.byteOffset, this.byteLength).setBigUint64(off, BigInt(val), true); return off + 8; }
    readInt32LE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getInt32(off, true); }
    readUInt32LE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getUint32(off, true); }
    readBigUInt64LE(off = 0) { return new DataView(this.buffer, this.byteOffset, this.byteLength).getBigUint64(off, true); }
    subarray(start, end) {
      const s = super.subarray(start, end);
      Object.setPrototypeOf(s, Buffer.prototype);
      return s;
    }
    slice(start, end) { return this.subarray(start, end); }
    indexOf(val, byteOffset = 0) {
      if (typeof val === 'number') return super.indexOf(val, byteOffset);
      const needle = typeof val === 'string' ? Buffer.from(val, 'utf8') : val instanceof Uint8Array ? val : Buffer.from(val);
      if (needle.length === 0) return Math.max(0, Math.min(byteOffset | 0, this.length));
      for (let i = Math.max(0, byteOffset | 0); i <= this.length - needle.length; i++) {
        let match = true;
        for (let j = 0; j < needle.length; j++) {
          if (this[i + j] !== needle[j]) { match = false; break; }
        }
        if (match) return i;
      }
      return -1;
    }
  }
  Buffer.prototype._isBuffer = true;
  g.Buffer = Buffer;

  const formatVal = (v) => {
    if (typeof v === 'string') return v;
    if (v instanceof Error) return v.stack || `${v.name}: ${v.message}`;
    try { return JSON.stringify(v); } catch { return String(v); }
  };
  g.console = {
    log: (...a) => host.log('info', a.map(formatVal).join(' ')),
    info: (...a) => host.log('info', a.map(formatVal).join(' ')),
    warn: (...a) => host.log('warn', a.map(formatVal).join(' ')),
    error: (...a) => host.log('error', a.map(formatVal).join(' ')),
    debug: (...a) => host.log('debug', a.map(formatVal).join(' ')),
    trace: (...a) => host.log('debug', a.map(formatVal).join(' ')),
    assert: (c, ...a) => { if (!c) host.log('error', 'Assertion failed: ' + a.map(formatVal).join(' ')); },
  };
  g.performance = { now: () => host.nowMs(), timeOrigin: Date.now(), mark() {}, measure() {} };

  let nextTimerId = 1;
  const timers = new Map();
  class TimerHandle {
    constructor(id) { this._id = id; this._ref = true; }
    unref() { this._ref = false; const t = timers.get(this._id); if (t) t.ref = false; return this; }
    ref() { this._ref = true; const t = timers.get(this._id); if (t) t.ref = true; return this; }
    hasRef() { return this._ref; }
    [Symbol.toPrimitive]() { return this._id; }
  }
  const scheduleTimer = (fn, delayMs, repeat, args) => {
    const id = nextTimerId++, ms = Math.max(0, Number(delayMs) || 0);
    timers.set(id, { id, fn, args, due: host.nowMs() + ms, interval: repeat ? Math.max(1, ms) : 0, ref: true });
    return new TimerHandle(id);
  };
  const cancelTimer = (h) => { if (h != null) timers.delete(typeof h === 'object' ? h._id : Number(h)); };
  g.setTimeout = (fn, ms = 0, ...args) => scheduleTimer(fn, ms, false, args);
  g.clearTimeout = cancelTimer;
  g.setInterval = (fn, ms = 0, ...args) => scheduleTimer(fn, ms, true, args);
  g.clearInterval = cancelTimer;
  g.setImmediate = (fn, ...args) => scheduleTimer(fn, 0, false, args);
  g.clearImmediate = cancelTimer;
  g.queueMicrotask = (fn) => { Promise.resolve().then(fn); };

  g.__hausTimerTick = () => {
    const now = host.nowMs();
    const due = [];
    for (const t of timers.values()) if (t.due <= now) due.push(t);
    for (const t of due) {
      if (!timers.has(t.id)) continue;
      if (t.interval > 0) t.due = now + t.interval; else timers.delete(t.id);
      if (typeof t.fn === 'function') t.fn(...t.args);
    }
    let nextWait = -1, hasRef = false;
    for (const t of timers.values()) {
      if (t.ref) hasRef = true;
      const w = Math.max(0, Math.ceil(t.due - host.nowMs()));
      if (nextWait < 0 || w < nextWait) nextWait = w;
    }
    return hasRef ? nextWait : -2;
  };

  class Event {
    constructor(type, init = {}) {
      this.type = String(type); this.bubbles = Boolean(init.bubbles); this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false; this.target = null; this.currentTarget = null;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() {}
    stopImmediatePropagation() {}
  }
  class CustomEvent extends Event {
    constructor(type, init = {}) { super(type, init); this.detail = init.detail ?? null; }
  }
  class EventTarget {
    constructor() { this._ev = new Map(); }
    addEventListener(type, fn) { if (!fn) return; let s = this._ev.get(type); if (!s) { s = new Set(); this._ev.set(type, s); } s.add(fn); }
    removeEventListener(type, fn) { this._ev.get(type)?.delete(fn); }
    dispatchEvent(event) {
      const s = this._ev.get(event.type);
      if (!s) return true;
      for (const fn of [...s]) {
        if (typeof fn === 'function') fn.call(this, event);
        else if (fn && typeof fn.handleEvent === 'function') fn.handleEvent(event);
      }
      return !event.defaultPrevented;
    }
  }
  class AbortSignal extends EventTarget {
    constructor() { super(); this.aborted = false; this.reason = undefined; this.onabort = null; }
    throwIfAborted() { if (this.aborted) throw this.reason; }
    static abort(reason) { const s = new AbortSignal(); s.aborted = true; s.reason = reason ?? new Error('AbortError'); return s; }
    static timeout(ms) { const c = new AbortController(); const t = setTimeout(() => c.abort(new Error('TimeoutError')), ms); t.unref?.(); return c.signal; }
    static any(signals) {
      const c = new AbortController();
      for (const sig of signals || []) {
        if (sig?.aborted) { c.abort(sig.reason); break; }
        sig?.addEventListener('abort', () => c.abort(sig.reason));
      }
      return c.signal;
    }
  }
  class AbortController {
    constructor() { this.signal = new AbortSignal(); }
    abort(reason) {
      if (this.signal.aborted) return;
      this.signal.aborted = true; this.signal.reason = reason ?? new Error('AbortError');
      const ev = new Event('abort'); this.signal.onabort?.(ev); this.signal.dispatchEvent(ev);
    }
  }
  g.Event = Event;
  g.CustomEvent = CustomEvent;
  g.EventTarget = EventTarget;
  g.AbortSignal = AbortSignal;
  g.AbortController = AbortController;
  g.DOMException = class DOMException extends Error {
    constructor(msg = '', name = 'Error') { super(msg); this.name = name; }
  };

  function EventEmitter() { this._l = new Map(); }
  EventEmitter.prototype.on = function(ev, fn) { if (!this._l) this._l = new Map(); let a = this._l.get(ev); if (!a) { a = []; this._l.set(ev, a); } a.push(fn); return this; };
  EventEmitter.prototype.addListener = EventEmitter.prototype.on;
  EventEmitter.prototype.once = function(ev, fn) { const w = (...args) => { this.off(ev, w); fn.apply(this, args); }; w._orig = fn; return this.on(ev, w); };
  EventEmitter.prototype.off = function(ev, fn) { const a = this._l?.get(ev); if (a) this._l.set(ev, a.filter((x) => x !== fn && x._orig !== fn)); return this; };
  EventEmitter.prototype.removeListener = EventEmitter.prototype.off;
  EventEmitter.prototype.removeAllListeners = function(ev) { if (!this._l) return this; if (ev) this._l.delete(ev); else this._l.clear(); return this; };
  EventEmitter.prototype.emit = function(ev, ...args) { const a = this._l?.get(ev); if (!a || !a.length) return false; for (const fn of [...a]) fn.apply(this, args); return true; };
  EventEmitter.prototype.listeners = function(ev) { return [...(this._l?.get(ev) || [])]; };
  EventEmitter.prototype.listenerCount = function(ev) { return this._l?.get(ev)?.length || 0; };
  EventEmitter.prototype.setMaxListeners = function() { return this; };
  EventEmitter.EventEmitter = EventEmitter;
  EventEmitter.default = EventEmitter;
  g.__hausEventEmitter = EventEmitter;

  g.structuredClone = (val) => {
    if (val === null || typeof val !== 'object') return val;
    if (val instanceof Uint8Array) return new Uint8Array(val);
    if (val instanceof Date) return new Date(val.getTime());
    if (Array.isArray(val)) return val.map((item) => g.structuredClone(item));
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = g.structuredClone(v);
    return out;
  };

  function randomUUID() {
    const b = cryptoNative.randomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = hexEncode(b);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  }
  g.crypto = {
    getRandomValues(arr) {
      const rnd = cryptoNative.randomBytes(arr.byteLength);
      new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength).set(rnd);
      return arr;
    },
    randomUUID,
    subtle: {
      async digest(alg, data) {
        const name = typeof alg === 'string' ? alg : alg.name;
        const u8 = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        return cryptoNative.hash(name, u8).buffer;
      },
    },
  };

  const procListeners = new Map();
  const procCfg = JSON.parse(host.configJson());
  const hrtime = () => {
    const ms = host.nowMs();
    const sec = Math.floor(ms / 1000);
    return [sec, Math.floor((ms - sec * 1000) * 1e6)];
  };
  hrtime.bigint = () => BigInt(Math.floor(host.nowMs() * 1e6));

  g.process = {
    title: 'haus-desktop-xp',
    platform: procCfg.platform,
    arch: procCfg.arch,
    argv: procCfg.argv,
    argv0: procCfg.argv[0] || 'haus-desktop-xp.exe',
    env: procCfg.env,
    version: 'v24.11.0',
    versions: { node: '24.11.0', bun: '1.4.0', openssl: '3.5.0' },
    pid: procCfg.pid || 1000,
    ppid: 0,
    execPath: osNative.execPath(),
    cwd: () => osNative.cwd(),
    exit: (code = 0) => { host.requestExit(Number(code) || 0); },
    hrtime,
    cpuUsage: () => ({ user: 0, system: 0 }),
    memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }),
    nextTick: (fn, ...args) => { Promise.resolve().then(() => fn(...args)); },
    stdin: { isTTY: true, on() {}, off() {}, once() {}, resume() {}, pause() {} },
    stdout: { isTTY: false, write: (s) => { host.log('info', String(s).replace(/\n$/, '')); return true; } },
    stderr: { isTTY: false, write: (s) => { host.log('error', String(s).replace(/\n$/, '')); return true; } },
    on(ev, fn) { let s = procListeners.get(ev); if (!s) { s = new Set(); procListeners.set(ev, s); } s.add(fn); return this; },
    once(ev, fn) { const w = (...a) => { this.off(ev, w); fn(...a); }; return this.on(ev, w); },
    off(ev, fn) { procListeners.get(ev)?.delete(fn); return this; },
    removeListener(ev, fn) { return this.off(ev, fn); },
    emit(ev, ...a) { const s = procListeners.get(ev); if (!s) return false; for (const fn of [...s]) fn(...a); return s.size > 0; },
  };

  g.Bun = {
    version: '1.4.0',
    gc: () => host.gc(),
  };
})();
