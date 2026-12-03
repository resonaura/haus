/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { connect, type TLSSocket } from 'node:tls';
import type { MediaNetworkTrustPolicy } from '@haus/core/media';
import {
  CAST_NAMESPACES,
  DEFAULT_MEDIA_RECEIVER_APP_ID,
  decodeCastV2Packet,
  encodeCastV2Packet,
  type CastWireMessage,
} from './cast.js';
import { resolveAndValidateMediaHost } from './network-guard.js';

/**
 * TLS CastV2 sender client for verified local/loopback Cast/Google Home/Open Screen destinations.
 */
export class CastV2SenderClient {
  private socket?: TLSSocket;
  private requestCounter = 1;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private readonly pendingResponses = new Map<
    number,
    {
      readonly resolve: (payload: Record<string, unknown>) => void;
      readonly reject: (err: Error) => void;
    }
  >();

  constructor(
    private readonly options: {
      readonly host: string;
      readonly port?: number;
      readonly trustPolicy?: MediaNetworkTrustPolicy;
      readonly onMessage?: (msg: CastWireMessage) => void;
    },
  ) {}

  async connect(): Promise<void> {
    const port = this.options.port ?? 8009;
    await resolveAndValidateMediaHost(
      this.options.host,
      port,
      this.options.trustPolicy ?? { allowPrivateLan: true, allowLoopback: true },
      'tcp:',
    );
    return new Promise((resolve, reject) => {
      let rxBuf: Buffer = Buffer.alloc(0);
      const sock = connect(
        {
          host: this.options.host,
          port,
          rejectUnauthorized: false,
        },
        () => {
          this.socket = sock;
          this.sendMessage({
            protocolVersion: 0,
            sourceId: 'sender-0',
            destinationId: 'receiver-0',
            namespace: CAST_NAMESPACES.Connection,
            payloadType: 'STRING',
            payloadUtf8: JSON.stringify({ type: 'CONNECT', origin: {} }),
          });
          this.heartbeatTimer = setInterval(() => {
            this.sendMessage({
              protocolVersion: 0,
              sourceId: 'sender-0',
              destinationId: 'receiver-0',
              namespace: CAST_NAMESPACES.Heartbeat,
              payloadType: 'STRING',
              payloadUtf8: JSON.stringify({ type: 'PING' }),
            });
          }, 5000);
          this.heartbeatTimer.unref();
          resolve();
        },
      );
      sock.once('error', reject);
      sock.on('data', (chunk: Buffer) => {
        rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
        while (rxBuf.length >= 4) {
          const bodyLen = rxBuf.readUInt32BE(0);
          if (rxBuf.length < 4 + bodyLen) break;
          const pkt = rxBuf.subarray(0, 4 + bodyLen);
          rxBuf = rxBuf.subarray(4 + bodyLen);
          try {
            const msg = decodeCastV2Packet(pkt);
            if (msg.payloadUtf8) {
              try {
                const parsed = JSON.parse(msg.payloadUtf8) as Record<string, unknown>;
                if (msg.namespace === CAST_NAMESPACES.Heartbeat && parsed.type === 'PING') {
                  try {
                    this.sendMessage({
                      protocolVersion: 0,
                      sourceId: msg.destinationId || 'sender-0',
                      destinationId: msg.sourceId || 'receiver-0',
                      namespace: CAST_NAMESPACES.Heartbeat,
                      payloadType: 'STRING',
                      payloadUtf8: JSON.stringify({ type: 'PONG' }),
                    });
                  } catch {
                    // Socket closed during PONG
                  }
                }
                const reqId = typeof parsed.requestId === 'number' ? parsed.requestId : undefined;
                if (reqId !== undefined && this.pendingResponses.has(reqId)) {
                  const waiter = this.pendingResponses.get(reqId)!;
                  this.pendingResponses.delete(reqId);
                  if (parsed.type === 'LOAD_FAILED' || parsed.type === 'INVALID_REQUEST') {
                    waiter.reject(
                      new Error(
                        typeof parsed.reason === 'string' ? parsed.reason : 'cast_load_failed',
                      ),
                    );
                  } else {
                    waiter.resolve(parsed);
                  }
                }
              } catch {
                // Non-JSON string payload
              }
            }
            this.options.onMessage?.(msg);
          } catch {
            sock.destroy();
          }
        }
      });
    });
  }

  private waitForRequest(requestId: number, timeoutMs = 8_000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingResponses.delete(requestId);
        reject(new Error('cast_request_timeout'));
      }, timeoutMs);
      timer.unref();
      this.pendingResponses.set(requestId, {
        resolve: (payload) => {
          clearTimeout(timer);
          resolve(payload);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
  }

  sendMessage(msg: CastWireMessage): void {
    if (!this.socket || this.socket.destroyed) throw new Error('cast_sender_not_connected');
    this.socket.write(encodeCastV2Packet(msg));
  }

  launch(appId = DEFAULT_MEDIA_RECEIVER_APP_ID): number {
    const requestId = this.requestCounter++;
    this.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: 'receiver-0',
      namespace: CAST_NAMESPACES.Receiver,
      payloadType: 'STRING',
      payloadUtf8: JSON.stringify({ type: 'LAUNCH', appId, requestId }),
    });
    return requestId;
  }

  async launchAndWait(
    appId = DEFAULT_MEDIA_RECEIVER_APP_ID,
  ): Promise<{ readonly transportId: string; readonly sessionId?: string }> {
    const requestId = this.launch(appId);
    const reply = await this.waitForRequest(requestId, 15_000);
    const status = reply.status as
      | { applications?: { appId?: string; transportId?: string; sessionId?: string }[] }
      | undefined;
    const app =
      status?.applications?.find((a) => a.appId === appId) ?? status?.applications?.[0];
    const transportId = app?.transportId ?? app?.sessionId ?? 'receiver-0';
    this.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: transportId,
      namespace: CAST_NAMESPACES.Connection,
      payloadType: 'STRING',
      payloadUtf8: JSON.stringify({ type: 'CONNECT', origin: {} }),
    });
    return { transportId, ...(app?.sessionId ? { sessionId: app.sessionId } : {}) };
  }

  async loadMedia(input: {
    readonly transportId: string;
    readonly contentId: string;
    readonly contentType: string;
    readonly title?: string;
    readonly streamType?: 'LIVE' | 'BUFFERED';
  }): Promise<Record<string, unknown>> {
    const requestId = this.requestCounter++;
    const promise = this.waitForRequest(requestId);
    this.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: input.transportId,
      namespace: CAST_NAMESPACES.Media,
      payloadType: 'STRING',
      payloadUtf8: JSON.stringify({
        type: 'LOAD',
        requestId,
        autoplay: true,
        media: {
          contentId: input.contentId,
          contentType: input.contentType,
          streamType: input.streamType ?? 'LIVE',
          metadata: { metadataType: 0, title: input.title ?? 'Haus Audio' },
        },
      }),
    });
    return promise;
  }

  stopMedia(transportId: string): void {
    const requestId = this.requestCounter++;
    this.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: transportId,
      namespace: CAST_NAMESPACES.Media,
      payloadType: 'STRING',
      payloadUtf8: JSON.stringify({ type: 'STOP', requestId }),
    });
  }

  getMediaStatus(transportId: string): number {
    const requestId = this.requestCounter++;
    this.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: transportId,
      namespace: CAST_NAMESPACES.Media,
      payloadType: 'STRING',
      payloadUtf8: JSON.stringify({ type: 'GET_STATUS', requestId }),
    });
    return requestId;
  }

  setVolume(level0to1: number, muted?: boolean): number {
    const requestId = this.requestCounter++;
    this.sendMessage({
      protocolVersion: 0,
      sourceId: 'sender-0',
      destinationId: 'receiver-0',
      namespace: CAST_NAMESPACES.Receiver,
      payloadType: 'STRING',
      payloadUtf8: JSON.stringify({
        type: 'SET_VOLUME',
        requestId,
        volume: {
          level: Math.max(0, Math.min(1, level0to1)),
          ...(muted !== undefined ? { muted } : {}),
        },
      }),
    });
    return requestId;
  }

  close(): void {
    for (const waiter of this.pendingResponses.values()) {
      waiter.reject(new Error('cast_sender_closed'));
    }
    this.pendingResponses.clear();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    this.socket?.destroy();
    this.socket = undefined;
  }
}
