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
  const { trackRef, sockets, udpSockets, dnsRequests, childProcs, toU8 } = g.__hausNetModules._internal;

  class UdpSocket extends EventEmitter {
    constructor(type) {
      super();
      const reuseAddr = typeof type === 'object' && type !== null ? Boolean(type.reuseAddr) : false;
      this._id = netN.udpCreate(reuseAddr);
      this._addr = { address: '0.0.0.0', port: 0, family: 'IPv4' };
      this._ref = true;
      this.destroyed = false;
      udpSockets.set(this._id, this);
    }
    bind(port = 0, address = '0.0.0.0', cb) {
      let p = 0; let addr = '0.0.0.0'; let fn = cb;
      if (typeof port === 'object' && port !== null) {
        p = Number(port.port || 0);
        addr = String(port.address || '0.0.0.0');
        fn = typeof address === 'function' ? address : cb;
      } else {
        p = Number(port || 0);
        if (typeof address === 'function') { fn = address; addr = '0.0.0.0'; }
        else if (address) addr = String(address);
      }
      if (typeof fn === 'function') this.once('listening', fn);
      if (this._ref) trackRef(`u:${this._id}`, true);
      netN.udpBind(this._id, p, addr);
      return this;
    }
    send(msg, offsetOrPort, lenOrAddr, portOrCb, addrOrCb, maybeCb) {
      let buf; let port; let addr; let cb;
      if (typeof lenOrAddr === 'string' && typeof portOrCb !== 'number') {
        buf = toU8(msg);
        port = Number(offsetOrPort);
        addr = lenOrAddr;
        cb = portOrCb;
      } else if (typeof offsetOrPort === 'number' && typeof lenOrAddr === 'number' && typeof portOrCb === 'number') {
        buf = toU8(msg).subarray(offsetOrPort, offsetOrPort + lenOrAddr);
        port = portOrCb;
        addr = String(addrOrCb || '127.0.0.1');
        cb = maybeCb;
      } else {
        buf = toU8(msg);
        port = Number(offsetOrPort);
        addr = String(lenOrAddr || '127.0.0.1');
        cb = portOrCb;
      }
      const ok = netN.udpSend(this._id, buf, port, addr);
      if (typeof cb === 'function') queueMicrotask(() => cb(ok ? null : new Error('UDP send failed')));
    }
    addMembership(multicast, iface) { netN.udpAddMembership(this._id, String(multicast), iface ? String(iface) : null); }
    dropMembership(multicast, iface) { netN.udpDropMembership(this._id, String(multicast), iface ? String(iface) : null); }
    setMulticastTTL(ttl) { netN.udpSetMulticastTtl(this._id, Number(ttl) || 1); }
    setMulticastLoopback(flag) { netN.udpSetMulticastLoopback(this._id, Boolean(flag)); }
    address() { return this._addr; }
    close(cb) {
      if (typeof cb === 'function') this.once('close', cb);
      trackRef(`u:${this._id}`, false);
      netN.udpClose(this._id);
      return this;
    }
    ref() { this._ref = true; if (!this.destroyed) trackRef(`u:${this._id}`, true); return this; }
    unref() { this._ref = false; trackRef(`u:${this._id}`, false); return this; }
  }

  const dnsLookupPromise = (hostname, opts) => {
    const family = typeof opts === 'number' ? opts : Number(opts?.family || 0);
    const all = Boolean(typeof opts === 'object' && opts?.all);
    return new Promise((resolve, reject) => {
      const reqId = netN.dnsLookup(String(hostname), family);
      trackRef(`d:${reqId}`, true);
      dnsRequests.set(reqId, { resolve, reject, all });
    });
  };
  const dnsLookupCb = (hostname, opts, cb) => {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    dnsLookupPromise(hostname, opts).then(
      (res) => (Array.isArray(res) ? cb(null, res) : cb(null, res.address, res.family)),
      (err) => cb(err),
    );
  };

  g.__hausDispatchNetEvent = (metaJson, payloadU8) => {
    const meta = JSON.parse(metaJson);
    if (meta.kind === 'tcpConnect' || meta.kind === 'tlsConnect') {
      const sock = sockets.get(meta.id);
      if (!sock) return;
      sock.connecting = false;
      sock.writable = true;
      sock.readable = true;
      sock.localAddress = meta.localAddress || '';
      sock.localPort = meta.localPort || 0;
      sock.remoteAddress = meta.remoteAddress || sock.remoteAddress;
      sock.remotePort = meta.remotePort || sock.remotePort;
      if (meta.kind === 'tlsConnect') {
        sock._tlsInfo = meta.info;
        sock.authorized = Boolean(meta.info?.authorized);
        sock.authorizationError = meta.info?.authorizationError || null;
        sock.emit('connect');
        sock.emit('secureConnect');
      } else {
        sock.emit('connect');
      }
      sock.emit('ready');
      return;
    }
    if (meta.kind === 'data') {
      const sock = sockets.get(meta.id);
      if (sock && payloadU8) sock._pushData(Buffer.from(payloadU8));
      return;
    }
    if (meta.kind === 'end') {
      const sock = sockets.get(meta.id);
      if (!sock) return;
      sock._ended = true;
      sock.readable = false;
      sock._readableState.ended = true;
      sock._readableState.endEmitted = true;
      sock.emit('end');
      sock._flushQueue();
      return;
    }
    if (meta.kind === 'error') {
      sockets.get(meta.id)?.emit('error', new Error(meta.message));
      return;
    }
    if (meta.kind === 'close') {
      const sock = sockets.get(meta.id);
      if (!sock) return;
      sockets.delete(meta.id);
      trackRef(`s:${meta.id}`, false);
      sock.destroyed = true;
      sock.writable = false;
      sock.readable = false;
      sock._ended = true;
      if (sock._timeoutTimer) { clearTimeout(sock._timeoutTimer); sock._timeoutTimer = null; }
      while (sock._iterWaiters.length > 0) sock._iterWaiters.shift().resolve({ value: undefined, done: true });
      sock.emit('close', Boolean(meta.hadError));
      return;
    }
    if (meta.kind === 'udpListening') {
      const u = udpSockets.get(meta.id);
      if (u) {
        u._addr = { address: meta.address, port: meta.port, family: meta.address.includes(':') ? 'IPv6' : 'IPv4' };
        u.emit('listening');
      }
      return;
    }
    if (meta.kind === 'udpMessage') {
      const u = udpSockets.get(meta.id);
      if (u && payloadU8) {
        u.emit('message', Buffer.from(payloadU8), {
          address: meta.address,
          port: meta.port,
          family: meta.address.includes(':') ? 'IPv6' : 'IPv4',
          size: payloadU8.byteLength,
        });
      }
      return;
    }
    if (meta.kind === 'udpError') { udpSockets.get(meta.id)?.emit('error', new Error(meta.message)); return; }
    if (meta.kind === 'udpClose') {
      const u = udpSockets.get(meta.id);
      if (u) { u.destroyed = true; udpSockets.delete(meta.id); trackRef(`u:${meta.id}`, false); u.emit('close'); }
      return;
    }
    if (meta.kind === 'dns') {
      const req = dnsRequests.get(meta.reqId);
      if (!req) return;
      dnsRequests.delete(meta.reqId);
      trackRef(`d:${meta.reqId}`, false);
      if (!meta.ok) req.reject(new Error(meta.error || 'DNS lookup failed'));
      else if (req.all) req.resolve(meta.addrs.map(([address, family]) => ({ address, family })));
      else req.resolve({ address: meta.addrs[0][0], family: meta.addrs[0][1] });
      return;
    }
    if (meta.kind === 'childStdout') { if (payloadU8) childProcs.get(meta.id)?._pushStdout(Buffer.from(payloadU8)); return; }
    if (meta.kind === 'childStderr') { if (payloadU8) childProcs.get(meta.id)?._pushStderr(Buffer.from(payloadU8)); return; }
    if (meta.kind === 'childError') { childProcs.get(meta.id)?.emit('error', new Error(meta.message)); return; }
    if (meta.kind === 'childExit') {
      const p = childProcs.get(meta.id);
      if (p) {
        childProcs.delete(meta.id);
        trackRef(`c:${meta.id}`, false);
        p.exitCode = meta.code;
        p.emit('exit', meta.code, null);
        p.emit('close', meta.code, null);
      }
    }
  };

  g.__hausNetModules.dgramMod = {
    Socket: UdpSocket,
    createSocket: (type, cb) => {
      const s = new UdpSocket(type);
      if (typeof cb === 'function') s.on('message', cb);
      return s;
    },
  };
  g.__hausNetModules.dnsPromisesMod = { lookup: dnsLookupPromise };
  g.__hausNetModules.dnsMod = { lookup: dnsLookupCb, promises: g.__hausNetModules.dnsPromisesMod };
})();
