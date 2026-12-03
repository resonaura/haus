/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Socket } from 'node:net';
import { TLSSocket } from 'node:tls';
import { classifyIpOrHost, MEDIA_API_PATHS } from '@haus/core/media';
import { enforceClientSecurity, tlsProfileOptions } from '@haus/ipc/tls';
import { HausMediaTransportClient, HausWirePacketKind } from '../transport/index.js';

export const NATIVE_MEDIA_UPGRADE = 'haus-native-media';

/** Credentials never travel to a renderer; use authenticated HTTPS or literal local loopback. */
export function secureNativeMediaUrl(baseUrl: string, path: string): URL {
  const url = new URL(path, baseUrl);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      (url.protocol !== 'http:' ||
        !/^[\d.:a-f]+$/i.test(host) ||
        classifyIpOrHost(host) !== 'loopback'))
  ) {
    throw new Error('system_audio_uplink_requires_encryption');
  }
  return url;
}

export async function openNativeRouteChannel(input: {
  readonly url: string;
  readonly token: string;
  readonly routeId: string;
  readonly sampleRate: number;
  readonly channels: number;
  readonly ca?: string | Buffer;
}): Promise<HausMediaTransportClient> {
  const url = secureNativeMediaUrl(input.url, MEDIA_API_PATHS.routeUplink(input.routeId));
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const tlsProfile = url.protocol === 'https:' ? tlsProfileOptions('hybrid-required') : undefined;
  const tlsOptions = tlsProfile ? { ...tlsProfile, ca: input.ca } : {};
  const verifySocket = (socket: Socket) => {
    if (!(socket instanceof TLSSocket)) return;
    const verify = () => {
      try {
        enforceClientSecurity(socket, 'hybrid-required', tlsProfile?.ecdhCurve);
      } catch {
        socket.destroy(new Error('native_media_hybrid_tls_required'));
      }
    };
    if (socket.connecting) socket.once('secureConnect', verify);
    else verify();
  };
  const credentials: unknown = await new Promise((resolve, reject) => {
    const body = Buffer.from(
      JSON.stringify({ sampleRate: input.sampleRate, channels: input.channels }),
    );
    const req = request(
      url,
      {
        ...tlsOptions,
        agent: false,
        method: 'POST',
        headers: {
          authorization: `Bearer ${input.token}`,
          'content-type': 'application/json',
          'content-length': body.length,
        },
        timeout: 4000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8192) res.destroy(new Error('invalid_native_media_credentials'));
          else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode !== 201) {
            reject(new Error(`native_media_admission_${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch {
            reject(new Error('invalid_native_media_credentials'));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('native_media_admission_timeout')));
    req.on('error', reject);
    req.on('socket', verifySocket);
    req.end(body);
  });
  if (!credentials || typeof credentials !== 'object')
    throw new Error('invalid_native_media_credentials');
  const { sessionId, sharedSecret, homeId, peerId, expiresAtMs } = credentials as Record<
    string,
    unknown
  >;
  if (
    typeof sessionId !== 'string' ||
    sessionId.length > 256 ||
    typeof sharedSecret !== 'string' ||
    sharedSecret.length < 32 ||
    sharedSecret.length > 256 ||
    typeof homeId !== 'string' ||
    typeof peerId !== 'string' ||
    typeof expiresAtMs !== 'number' ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= Date.now()
  ) {
    throw new Error('invalid_native_media_credentials');
  }
  const dial = () =>
    new Promise<Socket>((resolve, reject) => {
      const req = request(url, {
        ...tlsOptions,
        agent: false,
        method: 'GET',
        timeout: 4000,
        headers: {
          authorization: `Bearer ${input.token}`,
          connection: 'Upgrade',
          upgrade: NATIVE_MEDIA_UPGRADE,
          'x-haus-media-session': sessionId,
        },
      });
      req.once('upgrade', (res, socket, head) => {
        if (
          res.statusCode !== 101 ||
          res.headers.upgrade !== NATIVE_MEDIA_UPGRADE ||
          head.length > 0
        ) {
          socket.destroy();
          reject(new Error('native_media_upgrade_invalid'));
          return;
        }
        socket.setTimeout(0);
        resolve(socket);
      });
      req.once('response', (res) => {
        res.resume();
        reject(new Error(`native_media_upgrade_${res.statusCode}`));
      });
      req.once('timeout', () => req.destroy(new Error('native_media_upgrade_timeout')));
      req.once('error', reject);
      req.on('socket', verifySocket);
      req.end();
    });
  const client = new HausMediaTransportClient({
    sessionId,
    sharedSecret,
    homeId,
    peerId,
    expiresAtMs,
    host: url.hostname,
    port: Number(url.port) || 443,
    dial,
  });
  try {
    await client.connect();
    await client.sendAsync({
      kind: HausWirePacketKind.Hello,
      flags: 0,
      ptsUs: 0n,
      payload: Buffer.from(
        JSON.stringify({
          sessionId,
          homeId,
          peerId,
          codec: 'pcm-f32le',
          sampleRate: input.sampleRate,
          channels: input.channels,
          bidirectional: false,
        }),
      ),
    });
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}
