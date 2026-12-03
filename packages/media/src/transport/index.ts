/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomBytes } from 'node:crypto';
import { createServer, connect, type Server, type Socket } from 'node:net';
import {
  DEFAULT_MAX_FRAMES_PER_KEY,
  HAUS_CONNECTION_SALT_BYTES,
  HAUS_SALT_PREAMBLE_BYTES,
  HAUS_SALT_PREAMBLE_MAGIC,
  HausWirePacketKind,
  HausWireStreamParser,
  buildPerConnectionHkdfSalt,
  deriveHausTransportKey,
  encodeConnectionSaltPreamble,
  encodeEncryptedHausFrame,
  float32ToBytesLE,
  wipeHausKeyMaterial,
  type HausMediaWireFrame,
  type HausSessionKeyMaterial,
  type HausTransportCapabilitiesHello,
} from './codec.js';

export * from './codec.js';

const MAX_SEEN_CONNECTION_SALTS = 4096;

/**
 * Bidirectional AES-256-GCM encrypted Native Haus Media server (binds `127.0.0.1` by default).
 * Every TCP connection negotiates a fresh 128-bit random salt preamble (`HSLT`) so reconnecting
 * with the same `(sessionId, sharedSecret)` has a negligible random-salt collision probability.
 */
export class HausMediaTransportServer {
  private server?: Server;
  private readonly sockets = new Set<Socket>();
  private revoked = false;
  private readonly derivedKeys = new Set<HausSessionKeyMaterial>();
  private readonly seenConnectionSalts = new Set<string>();
  private readonly seenAuthTags = new Set<string>();

  constructor(
    private readonly options: {
      readonly sessionId: string;
      readonly sharedSecret: string;
      readonly homeId?: string;
      readonly expectedPeerId?: string;
      readonly requireHandshake?: boolean;
      readonly expiresAtMs?: number;
      readonly maxFramesPerKey?: number;
      readonly host?: string;
      readonly port?: number;
      readonly maxConnections?: number;
      readonly onFrame: (
        frame: HausMediaWireFrame,
        reply: (out: Omit<HausMediaWireFrame, 'sequence'>) => void,
      ) => unknown;
    },
  ) {}

  private derive(
    direction: 'c2s' | 's2c',
    epoch: number,
    connectionSalt: Uint8Array,
  ): HausSessionKeyMaterial {
    const homeId = this.options.homeId ?? 'home-default';
    const key = deriveHausTransportKey(
      this.options.sharedSecret,
      this.options.sessionId,
      direction,
      {
        homeId,
        peerId: this.options.expectedPeerId,
        epoch,
        salt: buildPerConnectionHkdfSalt(homeId, epoch, connectionSalt),
      },
    );
    this.derivedKeys.add(key);
    return key;
  }

  private rememberConnectionSalt(saltHex: string): boolean {
    if (this.seenConnectionSalts.has(saltHex)) return false;
    this.seenConnectionSalts.add(saltHex);
    if (this.seenConnectionSalts.size > MAX_SEEN_CONNECTION_SALTS) {
      const oldest = this.seenConnectionSalts.values().next().value;
      if (oldest) this.seenConnectionSalts.delete(oldest);
    }
    return true;
  }

  /** Accepts an already authorized stream (e.g. a native media HTTP Upgrade). */
  acceptSocket(socket: Socket): void {
    const maxFrames = this.options.maxFramesPerKey ?? DEFAULT_MAX_FRAMES_PER_KEY;
    const seenAuthTags = this.seenAuthTags;
    if (
      this.revoked ||
      this.sockets.size >= (this.options.maxConnections ?? 32) ||
      (this.options.expiresAtMs && Date.now() > this.options.expiresAtMs)
    ) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    socket.setNoDelay(true);
    let preambleBuf: Buffer = Buffer.alloc(0);
    let connSalt: Buffer | undefined;
    let parser: HausWireStreamParser | undefined;
    let s2c: HausSessionKeyMaterial | undefined;
    let c2s: HausSessionKeyMaterial | undefined;
    const connectionKeys = new Set<HausSessionKeyMaterial>();
    const derive = (direction: 'c2s' | 's2c', epoch: number, salt: Uint8Array) => {
      const key = this.derive(direction, epoch, salt);
      connectionKeys.add(key);
      return key;
    };
    const release = (key: HausSessionKeyMaterial | undefined) => {
      if (!key) return;
      wipeHausKeyMaterial(key);
      this.derivedKeys.delete(key);
      connectionKeys.delete(key);
    };
    let s2cSeq = 0;
    let handshaked = !this.options.requireHandshake;

    const sendReply = (out: Omit<HausMediaWireFrame, 'sequence'>) => {
      if (socket.destroyed || this.revoked || !connSalt || !s2c) return;
      if (this.options.expiresAtMs && Date.now() > this.options.expiresAtMs) {
        socket.destroy();
        return;
      }
      if (s2cSeq >= maxFrames) {
        const next = s2c.epoch + 1;
        if (next > 255) {
          socket.destroy();
          return;
        }
        release(s2c);
        s2c = derive('s2c', next, connSalt);
        s2cSeq = 0;
      }
      const flags = (out.flags & 0xff00) | (s2c.epoch & 0xff);
      const wire = encodeEncryptedHausFrame({ ...out, flags, sequence: s2cSeq++ }, s2c);
      socket.write(wire);
    };
    socket.on('data', (chunk: Buffer) => {
      // Bound in-flight application work to one socket chunk. TCP applies backpressure
      // while a destination/DSP worker consumes it; no detached per-frame promises.
      socket.pause();
      void (async () => {
        if (this.revoked || (this.options.expiresAtMs && Date.now() > this.options.expiresAtMs)) {
          socket.destroy();
          return;
        }
        try {
          let payloadChunk = chunk;
          if (!parser) {
            preambleBuf = preambleBuf.length === 0 ? chunk : Buffer.concat([preambleBuf, chunk]);
            if (preambleBuf.length < HAUS_SALT_PREAMBLE_BYTES) return;
            if (preambleBuf.readUInt32BE(0) !== HAUS_SALT_PREAMBLE_MAGIC) {
              throw new Error('missing_haus_connection_salt_preamble');
            }
            const salt = Buffer.from(preambleBuf.subarray(4, HAUS_SALT_PREAMBLE_BYTES));
            if (!this.rememberConnectionSalt(salt.toString('hex'))) {
              throw new Error('replayed_haus_connection_salt');
            }
            connSalt = salt;
            const c2s0 = derive('c2s', 0, salt);
            c2s = c2s0;
            s2c = derive('s2c', 0, salt);
            parser = new HausWireStreamParser(
              c2s0,
              (ep) => {
                release(c2s);
                c2s = derive('c2s', ep, salt);
                return c2s;
              },
              seenAuthTags,
            );
            payloadChunk = preambleBuf.subarray(HAUS_SALT_PREAMBLE_BYTES);
            preambleBuf = Buffer.alloc(0);
            if (payloadChunk.length === 0) return;
          }
          for (const frame of parser.push(payloadChunk)) {
            if (
              this.revoked ||
              socket.destroyed ||
              (this.options.expiresAtMs && Date.now() > this.options.expiresAtMs)
            )
              throw new Error('revoked_haus_session');
            if (frame.kind === HausWirePacketKind.Hello) {
              const hello = JSON.parse(
                Buffer.from(frame.payload).toString('utf8'),
              ) as Partial<HausTransportCapabilitiesHello>;
              if (
                this.options.requireHandshake &&
                (handshaked ||
                  hello.sessionId !== this.options.sessionId ||
                  (this.options.homeId && hello.homeId !== this.options.homeId))
              ) {
                throw new Error('invalid_haus_hello');
              }
              if (this.options.homeId && hello.homeId && hello.homeId !== this.options.homeId) {
                throw new Error('cross_home_hello_rejected');
              }
              if (this.options.expectedPeerId && hello.peerId !== this.options.expectedPeerId) {
                throw new Error('peer_identity_mismatch');
              }
              handshaked = true;
            } else if (!handshaked) {
              throw new Error('unauthenticated_frame_before_hello');
            }
            if (frame.kind === HausWirePacketKind.ClockProbe && frame.payload.byteLength >= 8) {
              const nowUs = BigInt(Math.round(performance.now() * 1000));
              const replyBuf = Buffer.allocUnsafe(24);
              Buffer.from(frame.payload.buffer, frame.payload.byteOffset, 8).copy(replyBuf, 0);
              replyBuf.writeBigInt64BE(nowUs, 8);
              replyBuf.writeBigInt64BE(nowUs, 16);
              sendReply({
                kind: HausWirePacketKind.ClockReply,
                flags: 0,
                ptsUs: nowUs,
                payload: replyBuf,
              });
            } else {
              await this.options.onFrame(frame, sendReply);
            }
          }
        } catch {
          socket.destroy();
        } finally {
          if (!socket.destroyed) socket.resume();
        }
      })();
    });
    socket.on('close', () => {
      this.sockets.delete(socket);
      for (const key of connectionKeys) release(key);
    });
    socket.on('error', () => socket.destroy());
  }

  async start(): Promise<{ readonly host: string; readonly port: number }> {
    const bindHost = this.options.host ?? '127.0.0.1';
    const bindPort = this.options.port ?? 0;
    return new Promise((resolve, reject) => {
      const srv = createServer((socket) => this.acceptSocket(socket));
      srv.once('error', reject);
      srv.listen(bindPort, bindHost, () => {
        this.server = srv;
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('invalid_server_address'));
          return;
        }
        resolve({ host: addr.address, port: addr.port });
      });
    });
  }

  /** Immediately revokes the transport session, drops active sockets, and zeroes key material. */
  revoke(): void {
    this.revoked = true;
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    for (const key of this.derivedKeys) wipeHausKeyMaterial(key);
    this.derivedKeys.clear();
  }

  async stop(): Promise<void> {
    this.revoke();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

export class HausMediaTransportClient {
  private socket?: Socket;
  private c2sSeq = 0;
  private connectionSalt: Buffer = randomBytes(HAUS_CONNECTION_SALT_BYTES);
  private c2s: HausSessionKeyMaterial;
  private s2c: HausSessionKeyMaterial;
  private readonly maxFramesPerKey: number;
  private onFrameHandler?: (frame: HausMediaWireFrame) => void;

  constructor(
    private readonly options: {
      readonly sessionId: string;
      readonly sharedSecret: string;
      readonly homeId?: string;
      readonly peerId?: string;
      readonly expiresAtMs?: number;
      readonly maxFramesPerKey?: number;
      readonly host: string;
      readonly port: number;
      readonly dial?: () => Promise<Socket>;
      readonly onFrame?: (frame: HausMediaWireFrame) => void;
    },
  ) {
    this.maxFramesPerKey = options.maxFramesPerKey ?? DEFAULT_MAX_FRAMES_PER_KEY;
    this.onFrameHandler = options.onFrame;
    this.c2s = this.derive('c2s', 0);
    this.s2c = this.derive('s2c', 0);
  }

  setOnFrame(handler: ((frame: HausMediaWireFrame) => void) | undefined): void {
    this.onFrameHandler = handler;
  }

  getConnectionSaltHex(): string {
    return this.connectionSalt.toString('hex');
  }

  private derive(direction: 'c2s' | 's2c', epoch: number): HausSessionKeyMaterial {
    const homeId = this.options.homeId ?? 'home-default';
    return deriveHausTransportKey(this.options.sharedSecret, this.options.sessionId, direction, {
      homeId,
      peerId: this.options.peerId,
      epoch,
      salt: buildPerConnectionHkdfSalt(homeId, epoch, this.connectionSalt),
    });
  }

  async connect(): Promise<void> {
    if (this.options.expiresAtMs && Date.now() > this.options.expiresAtMs) {
      throw new Error('haus_session_expired');
    }
    // Fresh 128-bit random salt makes cross-connection key/IV collisions negligibly probable.
    wipeHausKeyMaterial(this.c2s);
    wipeHausKeyMaterial(this.s2c);
    this.connectionSalt = randomBytes(HAUS_CONNECTION_SALT_BYTES);
    this.c2sSeq = 0;
    this.c2s = this.derive('c2s', 0);
    this.s2c = this.derive('s2c', 0);

    const parser = new HausWireStreamParser(this.s2c, (ep) => {
      wipeHausKeyMaterial(this.s2c);
      this.s2c = this.derive('s2c', ep);
      return this.s2c;
    });
    await new Promise<void>((resolve, reject) => {
      const attach = (sock: Socket) => {
        sock.setNoDelay(true);
        sock.write(encodeConnectionSaltPreamble(this.connectionSalt));
        this.socket = sock;
        sock.on('error', () => sock.destroy());
        sock.on('data', (chunk: Buffer) => {
          try {
            for (const frame of parser.push(chunk)) this.onFrameHandler?.(frame);
          } catch {
            sock.destroy();
          }
        });
        resolve();
      };
      if (this.options.dial) {
        void this.options.dial().then(attach, reject);
        return;
      }
      const onConnectError = (err: Error) => {
        sock.destroy();
        reject(err);
      };
      const sock = connect({ host: this.options.host, port: this.options.port }, () => {
        sock.off('error', onConnectError);
        attach(sock);
      });
      sock.once('error', onConnectError);
    });
  }

  /** Rotates the client-to-server AES-256-GCM key to a higher epoch and resets sequence numbers. */
  rekey(nextEpoch = this.c2s.epoch + 1): number {
    if (nextEpoch <= this.c2s.epoch || nextEpoch > 255) throw new Error('invalid_rekey_epoch');
    wipeHausKeyMaterial(this.c2s);
    this.c2s = this.derive('c2s', nextEpoch);
    this.c2sSeq = 0;
    return this.c2s.epoch;
  }

  sendPcm(samples: Float32Array, ptsUs: bigint): void {
    this.send({
      kind: HausWirePacketKind.AudioPcm,
      flags: 0,
      ptsUs,
      payload: float32ToBytesLE(samples),
    });
  }

  sendClockProbe(t1Us: bigint): void {
    const payload = Buffer.allocUnsafe(8);
    payload.writeBigInt64BE(t1Us, 0);
    this.send({
      kind: HausWirePacketKind.ClockProbe,
      flags: 0,
      ptsUs: t1Us,
      payload,
    });
  }

  send(frame: Omit<HausMediaWireFrame, 'sequence'>): boolean {
    if (!this.socket || this.socket.destroyed) throw new Error('haus_transport_not_connected');
    if (this.options.expiresAtMs && Date.now() > this.options.expiresAtMs) {
      this.close();
      throw new Error('haus_session_expired');
    }
    if (this.c2sSeq >= this.maxFramesPerKey) {
      this.rekey(this.c2s.epoch + 1);
    }
    const flags = (frame.flags & 0xff00) | (this.c2s.epoch & 0xff);
    const encoded = encodeEncryptedHausFrame(
      { ...frame, flags, sequence: this.c2sSeq++ },
      this.c2s,
    );
    if (this.socket.writableLength + encoded.byteLength > 1024 * 1024) {
      this.close();
      throw new Error('haus_transport_backpressure_limit');
    }
    return this.socket.write(encoded);
  }

  async sendAsync(frame: Omit<HausMediaWireFrame, 'sequence'>): Promise<void> {
    if (this.send(frame)) return;
    await this.waitForDrain();
  }

  async waitForDrain(): Promise<void> {
    const socket = this.socket;
    if (!socket || socket.destroyed) throw new Error('haus_transport_not_connected');
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        socket.off('drain', drained).off('close', closed).off('error', finish);
        if (error) reject(error);
        else resolve();
      };
      const drained = () => finish();
      const closed = () => finish(new Error('haus_transport_closed'));
      const timer = setTimeout(() => {
        finish(new Error('haus_transport_backpressure_timeout'));
        this.close();
      }, 4000);
      socket.once('drain', drained).once('close', closed).once('error', finish);
    });
  }

  close(): void {
    this.socket?.destroy();
    this.socket = undefined;
    wipeHausKeyMaterial(this.c2s);
    wipeHausKeyMaterial(this.s2c);
  }
}
