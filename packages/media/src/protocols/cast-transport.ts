/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createServer, type Server, type TLSSocket } from 'node:tls';
import { evaluateMediaUrlTrust, type MediaNetworkTrustPolicy } from '@haus/core/media';
import {
  CAST_NAMESPACES,
  DEFAULT_MEDIA_RECEIVER_APP_ID,
  decodeCastV2Packet,
  encodeCastV2Packet,
  type CastWireMessage,
  type OpenScreenReceiverIdentity,
} from './cast.js';
import { startSafeMediaUrlPlayback, type DecodedMediaStreamHandle } from './network-guard.js';
import { generateSelfSignedDevTlsCert } from './tls-dev-cert.js';

export { CastV2SenderClient } from './cast-sender.js';

export interface CastDevReceiverHandlers {
  readonly friendlyName: string;
  readonly identity: OpenScreenReceiverIdentity;
  readonly outputChannels?: number;
  readonly trustPolicy?: MediaNetworkTrustPolicy;
  readonly onLoad?: (media: { contentId: string; contentType: string; title?: string }) => void;
  readonly onDecodedAudioFrame?: (
    samples: Float32Array,
    frames: number,
    sampleRate: number,
    channels: number,
  ) => void;
  readonly onLoadError?: (error: Error) => void;
  readonly onControl?: (command: 'PLAY' | 'PAUSE' | 'STOP' | 'SEEK', value?: number) => void;
  readonly onVolume?: (level: number, muted: boolean) => void;
}

/**
 * Experimental pure-Node CastV2 TLS developer-cert receiver (NOT Google Open Screen C++ SDK).
 * Speaks TLS + length-prefixed CastMessage protobuf framing (`PING`/`PONG`, `LAUNCH`, `LOAD`,
 * `SET_VOLUME`, `PLAY`/`PAUSE`/`STOP`, `DEVICE_AUTH`). When `onDecodedAudioFrame` is attached,
 * `LOAD` fetches, FFmpeg-decodes, and confirms actual decoded audio frames before reporting
 * `PLAYING`, returning `LOAD_FAILED` if the media URL is unreachable or empty.
 */
export class CastV2DevReceiverServer {
  private server?: Server;
  private readonly clients = new Set<TLSSocket>();
  private volumeLevel = 0.5;
  private muted = false;
  private activeSessionId?: string;
  private activeContentId?: string;
  private activeDecoder?: DecodedMediaStreamHandle;

  constructor(private readonly handlers: CastDevReceiverHandlers) {}

  async start(port = 0, host = '127.0.0.1'): Promise<{ host: string; port: number }> {
    if (this.server) await this.stop();
    const { keyPem, certPem } = generateSelfSignedDevTlsCert(this.handlers.friendlyName);

    return new Promise((resolve, reject) => {
      const srv = createServer({ key: keyPem, cert: certPem }, (socket) => {
        this.clients.add(socket);
        let rxBuf: Buffer = Buffer.alloc(0);

        socket.on('data', (chunk: Buffer) => {
          rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
          while (rxBuf.length >= 4) {
            const bodyLen = rxBuf.readUInt32BE(0);
            if (bodyLen > 128 * 1024) {
              socket.destroy();
              return;
            }
            if (rxBuf.length < 4 + bodyLen) break;
            const packetBytes = rxBuf.subarray(0, 4 + bodyLen);
            rxBuf = rxBuf.subarray(4 + bodyLen);
            try {
              const msg = decodeCastV2Packet(packetBytes);
              this.handleMessage(socket, msg);
            } catch {
              socket.destroy();
              return;
            }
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
          reject(new Error('invalid_cast_tls_bind'));
          return;
        }
        resolve({ host: addr.address, port: addr.port });
      });
    });
  }

  private send(socket: TLSSocket, msg: CastWireMessage): void {
    if (!socket.destroyed) socket.write(encodeCastV2Packet(msg));
  }

  private handleMessage(socket: TLSSocket, msg: CastWireMessage): void {
    if (msg.namespace === CAST_NAMESPACES.Connection) return;

    if (msg.namespace === CAST_NAMESPACES.Heartbeat) {
      this.send(socket, {
        protocolVersion: 0,
        sourceId: msg.destinationId,
        destinationId: msg.sourceId,
        namespace: CAST_NAMESPACES.Heartbeat,
        payloadType: 'STRING',
        payloadUtf8: JSON.stringify({ type: 'PONG' }),
      });
      return;
    }

    if (msg.namespace === CAST_NAMESPACES.DeviceAuth && msg.payloadBinary) {
      const sig = this.handlers.identity.signAuthChallenge(msg.payloadBinary);
      this.send(socket, {
        protocolVersion: 0,
        sourceId: 'receiver-0',
        destinationId: msg.sourceId,
        namespace: CAST_NAMESPACES.DeviceAuth,
        payloadType: 'BINARY',
        payloadBinary: new Uint8Array(sig),
      });
      return;
    }

    if (msg.namespace === CAST_NAMESPACES.Receiver && msg.payloadUtf8) {
      const payload = JSON.parse(msg.payloadUtf8) as {
        type?: string;
        requestId?: number;
        appId?: string;
        volume?: { level?: number; muted?: boolean };
      };
      if (payload.type === 'LAUNCH') {
        this.activeSessionId = `session-${Date.now()}`;
        this.send(socket, {
          protocolVersion: 0,
          sourceId: 'receiver-0',
          destinationId: msg.sourceId,
          namespace: CAST_NAMESPACES.Receiver,
          payloadType: 'STRING',
          payloadUtf8: JSON.stringify({
            type: 'RECEIVER_STATUS',
            requestId: payload.requestId ?? 0,
            status: {
              applications: [
                {
                  appId: payload.appId ?? DEFAULT_MEDIA_RECEIVER_APP_ID,
                  sessionId: this.activeSessionId,
                  transportId: this.activeSessionId,
                  displayName: 'Haus Media Receiver',
                  isIdleScreen: false,
                  namespaces: [{ name: CAST_NAMESPACES.Media }],
                },
              ],
              volume: { level: this.volumeLevel, muted: this.muted },
            },
          }),
        });
      } else if (payload.type === 'SET_VOLUME') {
        if (typeof payload.volume?.level === 'number') {
          this.volumeLevel = Math.max(0, Math.min(1, payload.volume.level));
        }
        if (typeof payload.volume?.muted === 'boolean') {
          this.muted = payload.volume.muted;
        }
        this.handlers.onVolume?.(this.volumeLevel, this.muted);
        this.send(socket, {
          protocolVersion: 0,
          sourceId: 'receiver-0',
          destinationId: msg.sourceId,
          namespace: CAST_NAMESPACES.Receiver,
          payloadType: 'STRING',
          payloadUtf8: JSON.stringify({
            type: 'RECEIVER_STATUS',
            requestId: payload.requestId ?? 0,
            status: {
              ...(this.activeSessionId
                ? {
                    applications: [
                      {
                        appId: DEFAULT_MEDIA_RECEIVER_APP_ID,
                        sessionId: this.activeSessionId,
                        transportId: this.activeSessionId,
                        displayName: 'Haus Media Receiver',
                        isIdleScreen: false,
                        namespaces: [{ name: CAST_NAMESPACES.Media }],
                      },
                    ],
                  }
                : {}),
              volume: { level: this.volumeLevel, muted: this.muted },
            },
          }),
        });
      } else if (payload.type === 'GET_STATUS') {
        this.send(socket, {
          protocolVersion: 0,
          sourceId: 'receiver-0',
          destinationId: msg.sourceId,
          namespace: CAST_NAMESPACES.Receiver,
          payloadType: 'STRING',
          payloadUtf8: JSON.stringify({
            type: 'RECEIVER_STATUS',
            requestId: payload.requestId ?? 0,
            status: {
              ...(this.activeSessionId
                ? {
                    applications: [
                      {
                        appId: DEFAULT_MEDIA_RECEIVER_APP_ID,
                        sessionId: this.activeSessionId,
                        transportId: this.activeSessionId,
                        displayName: 'Haus Media Receiver',
                        isIdleScreen: false,
                        namespaces: [{ name: CAST_NAMESPACES.Media }],
                      },
                    ],
                  }
                : {}),
              volume: { level: this.volumeLevel, muted: this.muted },
            },
          }),
        });
      }
      return;
    }

    if (msg.namespace === CAST_NAMESPACES.Media && msg.payloadUtf8) {
      const payload = JSON.parse(msg.payloadUtf8) as {
        type?: string;
        requestId?: number;
        currentTime?: number;
        media?: { contentId?: string; contentType?: string; metadata?: { title?: string } };
      };
      if (payload.type === 'LOAD' && payload.media?.contentId) {
        const contentId = payload.media.contentId;
        const policy: MediaNetworkTrustPolicy = this.handlers.trustPolicy ?? {
          allowPrivateLan: true,
          allowLoopback: true,
          allowLinkLocal: false,
          allowHttpsPublic: false,
        };
        const urlCheck = evaluateMediaUrlTrust(contentId, policy);
        if (!urlCheck.allowed) {
          this.send(socket, {
            protocolVersion: 0,
            sourceId: this.activeSessionId ?? msg.destinationId,
            destinationId: msg.sourceId,
            namespace: CAST_NAMESPACES.Media,
            payloadType: 'STRING',
            payloadUtf8: JSON.stringify({
              type: 'LOAD_FAILED',
              requestId: payload.requestId ?? 0,
              reason: urlCheck.reason ?? 'unsafe_media_url',
            }),
          });
          return;
        }
        this.activeContentId = contentId;
        this.handlers.onLoad?.({
          contentId,
          contentType: payload.media.contentType ?? 'audio/wav',
          title: payload.media.metadata?.title,
        });

        if (this.handlers.onDecodedAudioFrame) {
          const onFrame = this.handlers.onDecodedAudioFrame;
          let replied = false;
          const sendPlaying = () => {
            if (replied) return;
            replied = true;
            this.send(socket, {
              protocolVersion: 0,
              sourceId: this.activeSessionId ?? msg.destinationId,
              destinationId: msg.sourceId,
              namespace: CAST_NAMESPACES.Media,
              payloadType: 'STRING',
              payloadUtf8: JSON.stringify({
                type: 'MEDIA_STATUS',
                requestId: payload.requestId ?? 0,
                status: [
                  {
                    mediaSessionId: 1,
                    playbackRate: 1,
                    playerState: 'PLAYING',
                    currentTime: 0,
                    supportedMediaCommands: 15,
                    volume: { level: this.volumeLevel, muted: this.muted },
                    media: {
                      contentId: this.activeContentId,
                      contentType: payload.media?.contentType ?? 'audio/wav',
                      streamType: 'BUFFERED',
                    },
                  },
                ],
              }),
            });
          };
          const sendLoadFailed = (reason: string) => {
            if (replied) return;
            replied = true;
            this.send(socket, {
              protocolVersion: 0,
              sourceId: this.activeSessionId ?? msg.destinationId,
              destinationId: msg.sourceId,
              namespace: CAST_NAMESPACES.Media,
              payloadType: 'STRING',
              payloadUtf8: JSON.stringify({
                type: 'LOAD_FAILED',
                requestId: payload.requestId ?? 0,
                reason,
              }),
            });
          };

          void this.activeDecoder?.stop().catch(() => undefined);
          const decoder = startSafeMediaUrlPlayback({
            url: contentId,
            channels: this.handlers.outputChannels ?? 2,
            policy,
            onPcmFrame: (samples, frames, sr, ch) => {
              sendPlaying();
              onFrame(samples, frames, sr, ch);
            },
            onError: (err) => {
              this.handlers.onLoadError?.(err);
              sendLoadFailed(err.message);
            },
          });
          this.activeDecoder = decoder;
          void decoder.done.then(
            ({ totalFrames }) => {
              if (totalFrames === 0) sendLoadFailed('media_url_decoded_empty_audio');
            },
            (err: unknown) => {
              sendLoadFailed(err instanceof Error ? err.message : 'cast_load_failed');
            },
          );
          return;
        }

        this.send(socket, {
          protocolVersion: 0,
          sourceId: this.activeSessionId ?? msg.destinationId,
          destinationId: msg.sourceId,
          namespace: CAST_NAMESPACES.Media,
          payloadType: 'STRING',
          payloadUtf8: JSON.stringify({
            type: 'MEDIA_STATUS',
            requestId: payload.requestId ?? 0,
            status: [{ playerState: 'PLAYING', media: { contentId: this.activeContentId } }],
          }),
        });
      } else if (payload.type === 'GET_STATUS') {
        this.send(socket, {
          protocolVersion: 0,
          sourceId: this.activeSessionId ?? msg.destinationId,
          destinationId: msg.sourceId,
          namespace: CAST_NAMESPACES.Media,
          payloadType: 'STRING',
          payloadUtf8: JSON.stringify({
            type: 'MEDIA_STATUS',
            requestId: payload.requestId ?? 0,
            status: this.activeContentId
              ? [
                  {
                    mediaSessionId: 1,
                    playbackRate: 1,
                    playerState: 'PLAYING',
                    currentTime: 0,
                    supportedMediaCommands: 15,
                    volume: { level: this.volumeLevel, muted: this.muted },
                    media: {
                      contentId: this.activeContentId,
                      contentType: 'audio/wav',
                      streamType: 'BUFFERED',
                    },
                  },
                ]
              : [],
          }),
        });
      } else if (payload.type === 'PLAY' || payload.type === 'PAUSE' || payload.type === 'STOP') {
        if (payload.type === 'STOP' || payload.type === 'PAUSE') {
          void this.activeDecoder?.stop().catch(() => undefined);
          this.activeDecoder = undefined;
        }
        this.handlers.onControl?.(payload.type);
      } else if (payload.type === 'SEEK' && typeof payload.currentTime === 'number') {
        this.handlers.onControl?.('SEEK', payload.currentTime);
      }
    }
  }

  async stop(): Promise<void> {
    await this.activeDecoder?.stop().catch(() => undefined);
    this.activeDecoder = undefined;
    for (const client of this.clients) client.destroy();
    this.clients.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}
