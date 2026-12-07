/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { connect, createServer, type Server, type Socket } from 'node:net';
import { evaluateMediaUrlTrust, type MediaNetworkTrustPolicy } from '@haus/core/media';
import {
  resolveAndValidateMediaHost,
  startSafeMediaUrlPlayback,
  type DecodedMediaStreamHandle,
} from './network-guard.js';

export const FCAST_DEFAULT_PORT = 46899;
export const FCAST_PROTOCOL_VERSION = 3;
const MAX_FCAST_BODY_BYTES = 256 * 1024;

export enum FCastOpcode {
  Play = 1,
  Pause = 2,
  Resume = 3,
  Stop = 4,
  Seek = 5,
  PlaybackUpdate = 6,
  VolumeUpdate = 7,
  SetVolume = 8,
  PlaybackError = 9,
  SetSpeed = 10,
  Version = 11,
  Ping = 12,
  Pong = 13,
  Initial = 14,
  PlayUpdate = 15,
  SetPlaylistItem = 16,
  SubscribeEvent = 17,
  UnsubscribeEvent = 18,
  Event = 19,
}

export interface FCastPlayMessage {
  readonly container: string;
  readonly url?: string;
  readonly content?: string;
  readonly time?: number;
  readonly speed?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly metadata?: {
    readonly type?: number;
    readonly title?: string;
    readonly thumbnailUrl?: string;
  };
}

export interface FCastPlaybackUpdateMessage {
  readonly generationTime: number;
  readonly time?: number;
  readonly duration?: number;
  readonly state: 0 | 1 | 2; // 0 = Idle, 1 = Playing, 2 = Paused
  readonly speed?: number;
}

export interface FCastVolumeMessage {
  readonly generationTime?: number;
  readonly volume: number; // 0.0 .. 1.0
}

export interface FCastPacket {
  readonly opcode: FCastOpcode;
  readonly body?: unknown;
}

/**
 * Encodes an FCast wire packet: `[size: uint32le, opcode: uint8, ...utf8JsonBody]`
 * where `size = 1 + bodyBytes`.
 */
export function encodeFCastPacket(opcode: FCastOpcode, body?: unknown): Buffer {
  const jsonBytes =
    body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : Buffer.alloc(0);
  if (jsonBytes.byteLength > MAX_FCAST_BODY_BYTES) {
    throw new Error('fcast_packet_too_large');
  }
  const header = Buffer.allocUnsafe(5);
  header.writeUInt32LE(1 + jsonBytes.byteLength, 0);
  header.writeUInt8(opcode, 4);
  return jsonBytes.byteLength > 0 ? Buffer.concat([header, jsonBytes]) : header;
}

export class FCastStreamParser {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): FCastPacket[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const packets: FCastPacket[] = [];

    while (this.buf.length >= 5) {
      const size = this.buf.readUInt32LE(0);
      if (size < 1 || size > MAX_FCAST_BODY_BYTES + 1) {
        this.buf = Buffer.alloc(0);
        throw new Error('invalid_fcast_packet_size');
      }
      const totalBytes = 4 + size;
      if (this.buf.length < totalBytes) break;

      const opcode = this.buf.readUInt8(4) as FCastOpcode;
      const bodyBytes = this.buf.subarray(5, totalBytes);
      this.buf = this.buf.subarray(totalBytes);

      const body =
        bodyBytes.byteLength > 0 ? (JSON.parse(bodyBytes.toString('utf8')) as unknown) : undefined;
      packets.push({ opcode, body });
    }

    return packets;
  }
}

export function validateSafeMediaFetchUrl(
  rawUrl: string,
  options?: {
    readonly allowHttpsPublic?: boolean;
    readonly allowLoopback?: boolean;
    readonly trustPolicy?: MediaNetworkTrustPolicy;
  },
): URL {
  const policy: MediaNetworkTrustPolicy = options?.trustPolicy ?? {
    allowPrivateLan: true,
    allowLoopback: options?.allowLoopback ?? true,
    allowLinkLocal: false,
    allowHttpsPublic: options?.allowHttpsPublic ?? false,
  };
  const check = evaluateMediaUrlTrust(rawUrl, policy);
  if (!check.allowed || !check.url) {
    throw new Error(check.reason ?? 'untrusted_external_media_url');
  }
  return check.url;
}

export class FCastReceiverServer {
  private server?: Server;
  private readonly clients = new Set<Socket>();
  private volume = 0.5;
  private playbackState: 0 | 1 | 2 = 0;
  private activeDecoder?: DecodedMediaStreamHandle;

  constructor(
    private readonly handlers: {
      readonly host?: string;
      readonly port?: number;
      readonly outputChannels?: number;
      readonly allowHttpsPublic?: boolean;
      readonly trustPolicy?: MediaNetworkTrustPolicy;
      readonly onPlay?: (msg: FCastPlayMessage) => void;
      readonly onDecodedAudioFrame?: (
        samples: Float32Array,
        frames: number,
        sampleRate: number,
        channels: number,
      ) => void;
      readonly onPlaybackError?: (error: Error) => void;
      readonly onPause?: () => void;
      readonly onResume?: () => void;
      readonly onStop?: () => void;
      readonly onSeek?: (timeSec: number) => void;
      readonly onVolume?: (volume: number) => void;
    },
  ) {}

  async start(): Promise<{ readonly host: string; readonly port: number }> {
    const host = this.handlers.host ?? '127.0.0.1';
    const port = this.handlers.port ?? 0;

    return new Promise((resolve, reject) => {
      const srv = createServer((socket) => {
        this.clients.add(socket);
        const parser = new FCastStreamParser();
        socket.write(encodeFCastPacket(FCastOpcode.Version, { version: FCAST_PROTOCOL_VERSION }));

        socket.on('data', (chunk: Buffer) => {
          try {
            for (const pkt of parser.push(chunk)) {
              this.handlePacket(socket, pkt);
            }
          } catch {
            socket.destroy();
          }
        });
        socket.on('close', () => this.clients.delete(socket));
        socket.on('error', () => socket.destroy());
      });

      srv.once('error', reject);
      srv.listen(port, host, () => {
        this.server = srv;
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('invalid_fcast_address'));
          return;
        }
        resolve({ host: addr.address, port: addr.port });
      });
    });
  }

  private handlePacket(socket: Socket, pkt: FCastPacket): void {
    switch (pkt.opcode) {
      case FCastOpcode.Ping:
        socket.write(encodeFCastPacket(FCastOpcode.Pong));
        break;
      case FCastOpcode.Version:
        socket.write(
          encodeFCastPacket(FCastOpcode.Initial, {
            displayName: 'Haus Media Receiver',
            appName: 'Haus',
          }),
        );
        break;
      case FCastOpcode.Play: {
        const msg = pkt.body as FCastPlayMessage | undefined;
        if (!msg || typeof msg.container !== 'string') {
          socket.write(
            encodeFCastPacket(FCastOpcode.PlaybackError, { message: 'Invalid Play payload' }),
          );
          return;
        }
        const policy: MediaNetworkTrustPolicy = this.handlers.trustPolicy ?? {
          allowPrivateLan: true,
          allowLoopback: true,
          allowLinkLocal: false,
          allowHttpsPublic: this.handlers.allowHttpsPublic ?? true,
        };
        if (msg.url) {
          validateSafeMediaFetchUrl(msg.url, { trustPolicy: policy });
        }
        void this.activeDecoder?.stop().catch(() => undefined);
        this.activeDecoder = undefined;
        this.playbackState = 1;
        this.handlers.onPlay?.(msg);
        if (msg.url && this.handlers.onDecodedAudioFrame) {
          this.activeDecoder = startSafeMediaUrlPlayback({
            url: msg.url,
            policy,
            channels: this.handlers.outputChannels ?? 2,
            onPcmFrame: this.handlers.onDecodedAudioFrame,
            onError: (err) => {
              this.playbackState = 0;
              this.handlers.onPlaybackError?.(err);
              this.broadcast(
                encodeFCastPacket(FCastOpcode.PlaybackError, { message: err.message }),
              );
              this.broadcastPlaybackUpdate(0);
            },
          });
        }
        this.broadcastPlaybackUpdate(msg.time ?? 0);
        break;
      }
      case FCastOpcode.Pause:
        void this.activeDecoder?.stop().catch(() => undefined);
        this.activeDecoder = undefined;
        this.playbackState = 2;
        this.handlers.onPause?.();
        this.broadcastPlaybackUpdate();
        break;
      case FCastOpcode.Resume:
        this.playbackState = 1;
        this.handlers.onResume?.();
        this.broadcastPlaybackUpdate();
        break;
      case FCastOpcode.Stop:
        void this.activeDecoder?.stop().catch(() => undefined);
        this.activeDecoder = undefined;
        this.playbackState = 0;
        this.handlers.onStop?.();
        this.broadcastPlaybackUpdate(0);
        break;
      case FCastOpcode.Seek: {
        const time = Number((pkt.body as { time?: unknown } | undefined)?.time ?? 0);
        if (Number.isFinite(time) && time >= 0) {
          this.handlers.onSeek?.(time);
          this.broadcastPlaybackUpdate(time);
        }
        break;
      }
      case FCastOpcode.SetVolume: {
        const vol = Number((pkt.body as { volume?: unknown } | undefined)?.volume ?? this.volume);
        if (Number.isFinite(vol)) {
          this.volume = Math.max(0, Math.min(1, vol));
          this.handlers.onVolume?.(this.volume);
          this.broadcast(
            encodeFCastPacket(FCastOpcode.VolumeUpdate, {
              generationTime: Date.now(),
              volume: this.volume,
            }),
          );
        }
        break;
      }
      default:
        break;
    }
  }

  broadcastPlaybackUpdate(time?: number, duration?: number): void {
    const update: FCastPlaybackUpdateMessage = {
      generationTime: Date.now(),
      state: this.playbackState,
      ...(time !== undefined ? { time } : {}),
      ...(duration !== undefined ? { duration } : {}),
      speed: 1,
    };
    this.broadcast(encodeFCastPacket(FCastOpcode.PlaybackUpdate, update));
  }

  private broadcast(wire: Buffer): void {
    for (const sock of this.clients) {
      if (!sock.destroyed) sock.write(wire);
    }
  }

  async stop(): Promise<void> {
    await this.activeDecoder?.stop().catch(() => undefined);
    this.activeDecoder = undefined;
    for (const sock of this.clients) sock.destroy();
    this.clients.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

export class FCastSenderClient {
  private socket?: Socket;

  constructor(
    private readonly options: {
      readonly host: string;
      readonly port?: number;
      readonly trustPolicy?: MediaNetworkTrustPolicy;
      readonly onPacket?: (packet: FCastPacket) => void;
    },
  ) {}

  async connect(): Promise<void> {
    const port = this.options.port ?? FCAST_DEFAULT_PORT;
    await resolveAndValidateMediaHost(
      this.options.host,
      port,
      this.options.trustPolicy ?? { allowPrivateLan: true, allowLoopback: true },
      'tcp:',
    );
    const parser = new FCastStreamParser();
    await new Promise<void>((resolve, reject) => {
      const sock = connect(
        { host: this.options.host, port: this.options.port ?? FCAST_DEFAULT_PORT },
        () => {
          sock.setNoDelay(true);
          this.socket = sock;
          sock.write(encodeFCastPacket(FCastOpcode.Version, { version: FCAST_PROTOCOL_VERSION }));
          resolve();
        },
      );
      sock.once('error', reject);
      sock.on('data', (chunk: Buffer) => {
        try {
          for (const pkt of parser.push(chunk)) {
            if (pkt.opcode === FCastOpcode.Ping) {
              sock.write(encodeFCastPacket(FCastOpcode.Pong));
            } else {
              this.options.onPacket?.(pkt);
            }
          }
        } catch {
          sock.destroy();
        }
      });
    });
  }

  play(message: FCastPlayMessage): void {
    this.send(FCastOpcode.Play, message);
  }

  pause(): void {
    this.send(FCastOpcode.Pause);
  }

  resume(): void {
    this.send(FCastOpcode.Resume);
  }

  stop(): void {
    this.send(FCastOpcode.Stop);
  }

  seek(timeSec: number): void {
    this.send(FCastOpcode.Seek, { time: Math.max(0, timeSec) });
  }

  setVolume(volume0to1: number): void {
    this.send(FCastOpcode.SetVolume, { volume: Math.max(0, Math.min(1, volume0to1)) });
  }

  send(opcode: FCastOpcode, body?: unknown): void {
    if (!this.socket || this.socket.destroyed) throw new Error('fcast_sender_not_connected');
    this.socket.write(encodeFCastPacket(opcode, body));
  }

  close(): void {
    this.socket?.destroy();
    this.socket = undefined;
  }
}
