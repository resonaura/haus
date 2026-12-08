/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

(() => {
  const g = globalThis;

  class URLSearchParams {
    constructor(init = '') {
      this._entries = [];
      if (typeof init === 'string') {
        const s = init.startsWith('?') ? init.slice(1) : init;
        if (s) for (const part of s.split('&')) {
          const eq = part.indexOf('=');
          const k = decodeURIComponent((eq >= 0 ? part.slice(0, eq) : part).replace(/\+/g, ' '));
          const v = decodeURIComponent((eq >= 0 ? part.slice(eq + 1) : '').replace(/\+/g, ' '));
          this._entries.push([k, v]);
        }
      } else if (init instanceof URLSearchParams) {
        this._entries = init._entries.map(([k, v]) => [k, v]);
      } else if (init && typeof init === 'object') {
        for (const [k, v] of Object.entries(init)) this._entries.push([String(k), String(v)]);
      }
    }
    get(k) { const f = this._entries.find(([ek]) => ek === k); return f ? f[1] : null; }
    getAll(k) { return this._entries.filter(([ek]) => ek === k).map(([, v]) => v); }
    has(k) { return this._entries.some(([ek]) => ek === k); }
    set(k, v) { this.delete(k); this._entries.push([String(k), String(v)]); }
    append(k, v) { this._entries.push([String(k), String(v)]); }
    delete(k) { this._entries = this._entries.filter(([ek]) => ek !== k); }
    entries() { return this._entries[Symbol.iterator](); }
    keys() { return this._entries.map(([k]) => k)[Symbol.iterator](); }
    values() { return this._entries.map(([, v]) => v)[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    toString() { return this._entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&'); }
  }

  class URL {
    constructor(input, base) {
      let raw = String(input);
      if (base && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
        const b = base instanceof URL ? base : new URL(base);
        const prefix = `${b.protocol}${b.host || b.protocol === 'file:' ? '//' + b.host : ''}`;
        const joined = raw.startsWith('/') ? raw : `${b.pathname.replace(/[^/]*$/, '')}${raw}`;
        const segs = [];
        for (const p of joined.split('/')) {
          if (!p || p === '.') continue;
          if (p === '..') { if (segs.length) segs.pop(); }
          else segs.push(p);
        }
        raw = `${prefix}/${segs.join('/')}${joined.endsWith('/') && segs.length ? '/' : ''}`;
      }
      const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(raw);
      if (!m) throw new TypeError(`Invalid URL: ${input}`);
      this._protocol = m[1].toLowerCase() + ':';
      const authority = m[2] || '';
      const at = authority.lastIndexOf('@');
      const hostPart = at >= 0 ? authority.slice(at + 1) : authority;
      const authPart = at >= 0 ? authority.slice(0, at) : '';
      const colonAuth = authPart.indexOf(':');
      this.username = colonAuth >= 0 ? authPart.slice(0, colonAuth) : authPart;
      this.password = colonAuth >= 0 ? authPart.slice(colonAuth + 1) : '';
      const portMatch = /^(.*):(\d+)$/.exec(hostPart);
      this.hostname = portMatch ? portMatch[1] : hostPart;
      this.port = portMatch ? portMatch[2] : '';
      this.pathname = m[3] || (this.host ? '/' : '');
      this.hash = m[5] || '';
      this.searchParams = new URLSearchParams(m[4] || '');
    }
    get protocol() { return this._protocol; }
    set protocol(v) { this._protocol = String(v).replace(/:?$/, ':').toLowerCase(); }
    get host() { return this.port ? `${this.hostname}:${this.port}` : this.hostname; }
    set host(v) {
      const m = /^(.*):(\d+)$/.exec(String(v));
      this.hostname = m ? m[1] : String(v);
      this.port = m ? m[2] : '';
    }
    get origin() { return this.host ? `${this.protocol}//${this.host}` : 'null'; }
    get search() { const s = this.searchParams.toString(); return s ? `?${s}` : ''; }
    set search(v) { this.searchParams = new URLSearchParams(v); }
    get href() {
      const s = this.search;
      return `${this.protocol}${this.host || this.protocol === 'file:' ? '//' + this.host : ''}${this.pathname}${s}${this.hash}`;
    }
    toString() { return this.href; }
    toJSON() { return this.href; }
  }

  g.URL = URL;
  g.URLSearchParams = URLSearchParams;
})();
