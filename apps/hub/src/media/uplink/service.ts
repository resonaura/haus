/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { TLSSocket } from 'node:tls';
import { randomUUID } from 'node:crypto';
import { classifyIpOrHost, isValidMediaSafeId, type MediaActorContext } from '@haus/core/media';
import {
  bytesLEToFloat32,
  generateEphemeralMediaSecret,
  HausMediaTransportServer,
  HausWirePacketKind,
} from '@haus/media';
import { HubAuthService } from '../../auth/service.js';
import { HUB_AUTH_SERVICE } from '../../auth/tokens.js';
import { actorFromMediaRequest } from '../media-http.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from '../media.service.js';

const UPGRADE = 'haus-native-media';
interface Admission {
  readonly sessionId: string;
  readonly clientSessionId: string;
  readonly clientId: string;
  readonly server: HausMediaTransportServer;
  readonly timer: ReturnType<typeof setInterval>;
}

@Injectable()
export class NativeUplinkService implements OnModuleDestroy {
  private readonly admissions = new Map<string, Admission>();
  private readonly unsubscribeRevocation: () => void;

  constructor(
    @Inject(HUB_MEDIA_SERVICE) private readonly media: HubMediaService,
    @Inject(HUB_AUTH_SERVICE) private readonly auth: HubAuthService,
  ) {
    this.unsubscribeRevocation = auth.onClientRevoked((clientId, sessionId) => {
      for (const [routeId, entry] of this.admissions) {
        if (entry.clientId === clientId && (!sessionId || entry.clientSessionId === sessionId))
          this.revoke(routeId);
      }
    });
  }

  private assertProtected(socket: Socket): void {
    if (socket instanceof TLSSocket && socket.encrypted) return;
    const remote = socket.remoteAddress ?? '';
    if (classifyIpOrHost(remote) !== 'loopback')
      throw new Error('native_media_requires_encrypted_admission');
  }

  issue(input: {
    readonly routeId: string;
    readonly actor: MediaActorContext;
    readonly clientSessionId: string;
    readonly sampleRate: number;
    readonly channels: number;
    readonly socket: Socket;
  }) {
    this.assertProtected(input.socket);
    const route = this.media.getActiveRouteRecord(input.routeId);
    const handle = this.media.getRouteExecutionHandle(input.routeId);
    if (!route || !handle) throw new Error('media_route_not_found');
    if (input.actor.homeId !== this.media.getAuthoritativeHomeId())
      throw new Error('cross_home_access_denied');
    if (input.actor.userId !== route.ownerUserId && input.actor.role !== 'admin')
      throw new Error('unauthorized_route_audio_write');
    if (
      !Number.isInteger(input.sampleRate) ||
      input.sampleRate < 8000 ||
      input.sampleRate > 192000 ||
      !Number.isInteger(input.channels) ||
      input.channels < 1 ||
      input.channels > 12
    )
      throw new Error('invalid_native_media_format');
    const format = handle.graph.nodes.find((node) => node.kind === 'source')?.format;
    if (format?.sampleRate !== input.sampleRate || format.channels !== input.channels)
      throw new Error('native_media_route_format_mismatch');
    if (!this.admissions.has(input.routeId) && this.admissions.size >= 32)
      throw new Error('too_many_media_uplinks');
    const sessionId = `uplink:${input.routeId}:${randomUUID()}`;
    const sharedSecret = generateEphemeralMediaSecret();
    const homeId = input.actor.homeId;
    const peerId = input.actor.pairedDeviceId ?? input.actor.userId;
    const expiresAtMs = Date.now() + 3600_000;
    let lastEndPtsUs = -1;
    let hello = false;
    let finished = false;
    const server = new HausMediaTransportServer({
      sessionId,
      sharedSecret,
      homeId,
      expectedPeerId: peerId,
      requireHandshake: true,
      maxConnections: 1,
      expiresAtMs,
      onFrame: async (frame) => {
        const current = this.media.getActiveRouteRecord(input.routeId);
        if (
          this.admissions.get(input.routeId)?.sessionId !== sessionId ||
          !current ||
          current.lease.generation !== route.lease.generation ||
          finished
        )
          throw new Error('revoked_media_uplink');
        if (frame.kind === HausWirePacketKind.Hello) {
          const payload: unknown = JSON.parse(Buffer.from(frame.payload).toString('utf8'));
          if (
            !payload ||
            typeof payload !== 'object' ||
            Reflect.get(payload, 'sampleRate') !== input.sampleRate ||
            Reflect.get(payload, 'channels') !== input.channels ||
            Reflect.get(payload, 'codec') !== 'pcm-f32le'
          )
            throw new Error('native_media_format_mismatch');
          hello = true;
          return;
        }
        if (!hello) throw new Error('native_media_hello_required');
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          if (
            !frame.payload.byteLength ||
            frame.payload.byteLength % (input.channels * 4) !== 0 ||
            frame.ptsUs < 0n ||
            frame.ptsUs > BigInt(Number.MAX_SAFE_INTEGER)
          )
            throw new Error('invalid_native_media_pcm');
          const ptsUs = Number(frame.ptsUs);
          if (ptsUs < lastEndPtsUs - 1) throw new Error('duplicate_or_reordered_native_pcm');
          const pcm = bytesLEToFloat32(frame.payload);
          if (!pcm.every(Number.isFinite)) throw new Error('nonfinite_native_media_pcm');
          await this.media.ingestRoutePcm({
            routeId: input.routeId,
            actor: input.actor,
            interleavedFloat32: pcm,
            channels: input.channels,
            ptsUs,
          });
          lastEndPtsUs = ptsUs + (pcm.length / input.channels / input.sampleRate) * 1e6;
        } else if (frame.kind === HausWirePacketKind.Goodbye) {
          finished = true;
          await this.media.ingestRoutePcm({
            routeId: input.routeId,
            actor: input.actor,
            interleavedFloat32: new Float32Array(),
            channels: input.channels,
            ptsUs: Math.max(0, lastEndPtsUs),
            eof: true,
          });
          server.revoke();
        } else {
          throw new Error('unsupported_native_uplink_frame');
        }
      },
    });
    this.revoke(input.routeId);
    const timer = setInterval(() => {
      const current = this.media.getActiveRouteRecord(input.routeId);
      if (
        finished ||
        Date.now() > expiresAtMs ||
        !current ||
        (current.authLeaseExpiresAtMs !== undefined && Date.now() > current.authLeaseExpiresAtMs)
      ) {
        this.revoke(input.routeId);
      }
    }, 1000);
    timer.unref();
    this.admissions.set(input.routeId, {
      sessionId,
      clientSessionId: input.clientSessionId,
      clientId: peerId,
      server,
      timer,
    });
    return { sessionId, sharedSecret, homeId, peerId, expiresAtMs };
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const match = /^\/api\/media\/routes\/([^/?]+)\/uplink$/.exec(req.url ?? '');
    if (!match) return false;
    if (!(socket instanceof Socket) || req.headers.upgrade !== UPGRADE || head.length > 0) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return true;
    }
    socket.pause();
    void (async () => {
      try {
        this.assertProtected(socket);
        const routeId = decodeURIComponent(match[1] ?? '');
        if (!isValidMediaSafeId(routeId)) throw new Error('invalid_route_id');
        const auth = req.headers.authorization;
        const session = auth?.startsWith('Bearer ')
          ? await this.auth.authenticate(auth.slice(7).trim())
          : undefined;
        const entry = this.admissions.get(routeId);
        if (
          !session ||
          !entry ||
          session.sessionId !== entry.clientSessionId ||
          req.headers['x-haus-media-session'] !== entry.sessionId ||
          !this.media.getActiveRouteRecord(routeId)
        ) {
          throw new Error('unauthorized_native_uplink');
        }
        actorFromMediaRequest({ user: session }, this.media);
        if (socket.destroyed) return;
        socket.write(
          `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${UPGRADE}\r\n\r\n`,
        );
        entry.server.acceptSocket(socket);
        socket.resume();
      } catch {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      }
    })();
    return true;
  }

  private revoke(routeId: string): void {
    const entry = this.admissions.get(routeId);
    if (!entry) return;
    clearInterval(entry.timer);
    entry.server.revoke();
    this.admissions.delete(routeId);
  }

  onModuleDestroy(): void {
    this.unsubscribeRevocation();
    for (const id of this.admissions.keys()) this.revoke(id);
  }
}
