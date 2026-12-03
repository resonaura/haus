/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { AIRPLAY_RECEIVER_CATEGORIES, type AirPlayReceiverCategory } from '@haus/core/media';
import { AirPlayHapPairVerifyServer } from './airplay-pairing.js';
import {
  AirPlayRtpReceiverSockets,
  formatAirPlayInfoPlistXml,
  type AirPlayRtpFrame,
} from './airplay-transport.js';

export * from './airplay-pairing.js';
export * from './airplay-transport.js';

/**
 * Documented `_airplay._tcp` 64-bit feature flags (split into `0xLOW,0xHIGH` hex TXT string).
 * Only capabilities genuinely implemented and verified in a given configuration are advertised.
 */
export const AIRPLAY_FEATURE_BITS = {
  Audio: 1n << 9n,
  RedundantAudio: 1n << 11n,
  AudioPcm: 1n << 18n,
  AudioAlac: 1n << 19n,
  AudioAac: 1n << 20n,
  SupportsLegacyPairing: 1n << 27n,
  SupportsUnifiedMediaControl: 1n << 30n,
  SupportsCoreUtilsPairingAndEncryption: 1n << 38n,
  SupportsBufferedAudio: 1n << 40n,
  SupportsPTP: 1n << 41n,
  SupportsHKPairingAndAccessControl: 1n << 46n,
  SupportsTransientPairing: 1n << 48n,
} as const;

export interface ParsedAirPlayTxt {
  readonly deviceId?: string;
  readonly model?: string;
  readonly publicIdentity?: string;
  readonly groupUuid?: string;
  readonly featuresMask: bigint;
  readonly supportsAirPlay2Multiroom: boolean;
  readonly supportsPtpClock: boolean;
  readonly supportsHomeKitSpeakerPairing: boolean;
  readonly requiresPasswordOrPin: boolean;
}

export function parseAirPlayFeaturesField(raw?: string): bigint {
  if (!raw) return 0n;
  const parts = raw.split(',').map((p) => p.trim());
  const parseHex = (s?: string): bigint => {
    if (!s) return 0n;
    const clean = s.toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]+$/.test(clean)) return 0n;
    return BigInt(`0x${clean}`);
  };
  const low = parseHex(parts[0]);
  const high = parseHex(parts[1]);
  return (high << 32n) | (low & 0xffffffffn);
}

export function formatAirPlayFeaturesField(mask: bigint): string {
  const low = Number(mask & 0xffffffffn) >>> 0;
  const high = Number((mask >> 32n) & 0xffffffffn) >>> 0;
  return high > 0
    ? `0x${low.toString(16).toUpperCase()},0x${high.toString(16).toUpperCase()}`
    : `0x${low.toString(16).toUpperCase()}`;
}

export function parseAirPlayAdvertisementTxt(
  txt: Readonly<Record<string, string>>,
): ParsedAirPlayTxt {
  const featuresMask = parseAirPlayFeaturesField(txt.features ?? txt.ft);
  const flags = Number.parseInt(String(txt.flags ?? txt.sf ?? '0').replace(/^0x/i, ''), 16) || 0;

  return {
    deviceId: txt.deviceid ?? txt.id,
    model: txt.model ?? txt.am,
    publicIdentity: txt.pi ?? txt.psi,
    groupUuid: txt.gid,
    featuresMask,
    supportsAirPlay2Multiroom:
      (featuresMask & AIRPLAY_FEATURE_BITS.SupportsBufferedAudio) !== 0n &&
      (featuresMask & AIRPLAY_FEATURE_BITS.SupportsPTP) !== 0n,
    supportsPtpClock: (featuresMask & AIRPLAY_FEATURE_BITS.SupportsPTP) !== 0n,
    supportsHomeKitSpeakerPairing:
      (featuresMask & AIRPLAY_FEATURE_BITS.SupportsHKPairingAndAccessControl) !== 0n,
    requiresPasswordOrPin: (flags & 0x80) !== 0 || txt.pw === 'true' || txt.pw === '1',
  };
}

export interface AirPlayReceiverAdvertisementSpec {
  readonly hubId: string;
  readonly friendlyName: string;
  readonly category: AirPlayReceiverCategory;
  readonly port: number;
  readonly deviceMacId: string;
  readonly ed25519PublicKeyHex: string;
  readonly ptpAvailable: boolean;
  readonly appleHomeEnabled: boolean;
  readonly requiresPin: boolean;
}

/**
 * Builds truthful `_airplay._tcp` and `_raop._tcp` DNS-SD advertisements.
 * Advertises PTP / AirPlay 2 multiroom & Apple Home speaker pairing ONLY when `ptpAvailable` / `appleHomeEnabled` are active.
 */
export function buildAirPlayReceiverAdvertisements(spec: AirPlayReceiverAdvertisementSpec): {
  readonly airplayService: {
    readonly name: string;
    readonly type: '_airplay._tcp';
    readonly port: number;
    readonly txt: Record<string, string>;
  };
  readonly raopService: {
    readonly name: string;
    readonly type: '_raop._tcp';
    readonly port: number;
    readonly txt: Record<string, string>;
  };
} {
  let mask =
    AIRPLAY_FEATURE_BITS.Audio |
    AIRPLAY_FEATURE_BITS.RedundantAudio |
    AIRPLAY_FEATURE_BITS.AudioPcm |
    AIRPLAY_FEATURE_BITS.AudioAlac |
    AIRPLAY_FEATURE_BITS.AudioAac |
    AIRPLAY_FEATURE_BITS.SupportsCoreUtilsPairingAndEncryption |
    AIRPLAY_FEATURE_BITS.SupportsTransientPairing;

  if (spec.ptpAvailable) {
    mask |=
      AIRPLAY_FEATURE_BITS.SupportsBufferedAudio |
      AIRPLAY_FEATURE_BITS.SupportsPTP |
      AIRPLAY_FEATURE_BITS.SupportsUnifiedMediaControl;
  }
  if (spec.appleHomeEnabled && spec.ptpAvailable) {
    mask |= AIRPLAY_FEATURE_BITS.SupportsHKPairingAndAccessControl;
  }

  const categoryMeta = AIRPLAY_RECEIVER_CATEGORIES[spec.category];
  const publicUuid = createHash('sha256')
    .update(`haus-airplay-pi:${spec.hubId}`)
    .digest('hex')
    .slice(0, 32)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

  const flags = spec.requiresPin ? '0x84' : '0x4';
  const compactHexMac = spec.deviceMacId.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();

  return {
    airplayService: {
      name: spec.friendlyName,
      type: '_airplay._tcp',
      port: spec.port,
      txt: {
        acl: '0',
        deviceid: spec.deviceMacId.toUpperCase(),
        features: formatAirPlayFeaturesField(mask),
        flags,
        model: categoryMeta.advertisedModelToken,
        manufacturer: 'Haus',
        pi: publicUuid,
        pk: spec.ed25519PublicKeyHex,
        srcvers: '366.0',
        vv: '2',
      },
    },
    raopService: {
      name: `${compactHexMac}@${spec.friendlyName}`,
      type: '_raop._tcp',
      port: spec.port,
      txt: {
        ch: '2',
        cn: '0,1,2',
        da: 'true',
        et: '0,4',
        ft: formatAirPlayFeaturesField(mask),
        md: '0,1,2',
        am: categoryMeta.advertisedModelToken,
        pk: spec.ed25519PublicKeyHex,
        pw: spec.requiresPin ? 'true' : 'false',
        sf: flags,
        sr: '44100',
        ss: '16',
        tp: 'UDP',
        vn: '65537',
        vs: '366.0',
      },
    },
  };
}

/**
 * Generates a persistent Ed25519 AirPlay / HomeKit speaker identity keypair for a Haus Hub.
 */
export function generateAirPlayIdentityKeypair(): {
  readonly publicKeyHex: string;
  readonly privateKeyPem: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  // Ed25519 SPKI DER ends with the raw 32-byte public key.
  const rawPub = spkiDer.subarray(spkiDer.byteLength - 32);
  return {
    publicKeyHex: rawPub.toString('hex'),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export function loadOrCreateAirPlayIdentityKeypair(persistedPrivateKeyPem?: string): {
  readonly publicKeyHex: string;
  readonly privateKeyPem: string;
} {
  if (persistedPrivateKeyPem) {
    try {
      const priv = createPrivateKey(persistedPrivateKeyPem);
      const pub = createPublicKey(priv);
      const spkiDer = pub.export({ type: 'spki', format: 'der' });
      const rawPub = spkiDer.subarray(spkiDer.byteLength - 32);
      return {
        publicKeyHex: rawPub.toString('hex'),
        privateKeyPem: priv.export({ type: 'pkcs8', format: 'pem' }).toString(),
      };
    } catch {
      // Fall through to clean key generation if stored PEM was corrupted
    }
  }
  return generateAirPlayIdentityKeypair();
}

export function raopDbToLinearVolume(raopDb: number): number {
  if (raopDb <= -144) return 0;
  // RAOP volume ranges from -30.0 dB (quietest audible) to 0.0 dB (unity), with -144.0 = muted.
  const clamped = Math.max(-30, Math.min(0, raopDb));
  return Math.max(0, Math.min(1, (clamped + 30) / 30));
}

export function linearVolumeToRaopDb(volume0to1: number): number {
  if (volume0to1 <= 0.001) return -144.0;
  const clamped = Math.max(0, Math.min(1, volume0to1));
  return -30 + clamped * 30;
}

/**
 * RAOP / AirPlay RTSP/1.0 control session server handling `OPTIONS`, `GET /info`, `ANNOUNCE`,
 * `SETUP`, `RECORD`, `SET_PARAMETER` (volume & metadata), `FLUSH`, and `TEARDOWN`.
 */
export class AirPlayRtspControlServer {
  private server?: Server;
  private readonly sockets = new Set<Socket>();
  private readonly rtpSockets = new AirPlayRtpReceiverSockets();
  private readonly identity: { readonly publicKeyHex: string; readonly privateKeyPem: string };
  private readonly verifiedSockets = new WeakSet<Socket>();

  constructor(
    private readonly options: {
      readonly friendlyName: string;
      readonly deviceMacId: string;
      readonly category: AirPlayReceiverCategory;
      readonly host?: string;
      readonly port?: number;
      readonly ed25519PrivateKeyPem?: string;
      readonly trustedClientKeys?: ReadonlyMap<string, Uint8Array>;
      readonly requirePairVerify?: boolean;
      readonly onPairVerifyEstablished?: (peerId: string) => void;
      readonly onAudioFrame?: (frame: AirPlayRtpFrame) => void;
      readonly onVolumePct?: (volumePct: number) => void;
      readonly onMetadataText?: (info: {
        readonly title?: string;
        readonly artist?: string;
      }) => void;
      readonly onSessionState?: (state: 'streaming' | 'flushed' | 'stopped') => void;
    },
  ) {
    this.identity = loadOrCreateAirPlayIdentityKeypair(options.ed25519PrivateKeyPem);
  }

  get publicKeyHex(): string {
    return this.identity.publicKeyHex;
  }

  async start(): Promise<{
    readonly host: string;
    readonly port: number;
    readonly audioPort: number;
    readonly controlPort: number;
    readonly timingPort: number;
  }> {
    const host = this.options.host ?? '127.0.0.1';
    const port = this.options.port ?? 0;
    const udpPorts = await this.rtpSockets.start(host, this.options.onAudioFrame);
    const sep = Buffer.from('\r\n\r\n', 'ascii');

    return new Promise((resolve, reject) => {
      const srv = createServer((socket) => {
        this.sockets.add(socket);
        const pairServer = new AirPlayHapPairVerifyServer(
          this.options.deviceMacId,
          this.identity.privateKeyPem,
          this.options.trustedClientKeys,
        );
        let rawBuf: Buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          rawBuf = rawBuf.length === 0 ? chunk : Buffer.concat([rawBuf, chunk]);
          if (rawBuf.byteLength > 128 * 1024) {
            socket.destroy();
            return;
          }
          while (true) {
            const headerEnd = rawBuf.indexOf(sep);
            if (headerEnd === -1) return;

            const headText = rawBuf.subarray(0, headerEnd).toString('latin1');
            const lines = headText.split('\r\n');
            const reqLine = lines[0] ?? '';
            const headers: Record<string, string> = {};
            for (let i = 1; i < lines.length; i++) {
              const idx = lines[i]!.indexOf(':');
              if (idx > 0) {
                headers[lines[i]!.slice(0, idx).trim().toLowerCase()] = lines[i]!
                  .slice(idx + 1)
                  .trim();
              }
            }
            const contentLen = Math.max(
              0,
              Number.parseInt(headers['content-length'] ?? '0', 10) || 0,
            );
            if (rawBuf.byteLength < headerEnd + 4 + contentLen) return;

            const bodyBytes = Buffer.from(rawBuf.subarray(headerEnd + 4, headerEnd + 4 + contentLen));
            rawBuf = rawBuf.subarray(headerEnd + 4 + contentLen);
            this.handleRtsp(socket, pairServer, reqLine, headers, bodyBytes);
          }
        });
        socket.on('close', () => this.sockets.delete(socket));
        socket.on('error', () => socket.destroy());
      });

      srv.once('error', reject);
      srv.listen(port, host, () => {
        this.server = srv;
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('invalid_airplay_bind'));
          return;
        }
        resolve({
          host: addr.address,
          port: addr.port,
          audioPort: udpPorts.audioPort,
          controlPort: udpPorts.controlPort,
          timingPort: udpPorts.timingPort,
        });
      });
    });
  }

  private handleRtsp(
    socket: Socket,
    pairServer: AirPlayHapPairVerifyServer,
    reqLine: string,
    headers: Record<string, string>,
    bodyBytes: Buffer,
  ): void {
    const [method = '', path = ''] = reqLine.split(' ');
    const cseq = headers.cseq ?? '1';
    const reply = (
      status: string,
      extraHeaders: Record<string, string> = {},
      respBody: string | Buffer = '',
    ) => {
      const outBytes = Buffer.isBuffer(respBody) ? respBody : Buffer.from(respBody, 'utf8');
      const hdrs = [
        `RTSP/1.0 ${status}`,
        `CSeq: ${cseq}`,
        'Server: AirTunes/366.0',
        ...(outBytes.byteLength > 0 ? [`Content-Length: ${outBytes.byteLength}`] : []),
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ].join('\r\n');
      socket.write(Buffer.concat([Buffer.from(hdrs, 'utf8'), outBytes]));
    };

    switch (method.toUpperCase()) {
      case 'OPTIONS':
        reply('200 OK', {
          Public:
            'ANNOUNCE, SETUP, RECORD, PAUSE, FLUSH, TEARDOWN, OPTIONS, GET_PARAMETER, SET_PARAMETER, POST, GET',
        });
        break;
      case 'GET':
        if (path === '/info') {
          const model = AIRPLAY_RECEIVER_CATEGORIES[this.options.category].advertisedModelToken;
          if ((headers.accept ?? '').toLowerCase().includes('application/json')) {
            reply('200 OK', { 'Content-Type': 'application/json' }, JSON.stringify({
              name: this.options.friendlyName, deviceid: this.options.deviceMacId, model,
              pk: this.identity.publicKeyHex, pairVerifySupported: true, fairPlayDrmSupported: false,
            }));
          } else {
            reply('200 OK', { 'Content-Type': 'text/x-apple-plist+xml' }, formatAirPlayInfoPlistXml({
              friendlyName: this.options.friendlyName, deviceMacId: this.options.deviceMacId,
              model, publicKeyHex: this.identity.publicKeyHex,
            }));
          }
        } else { reply('200 OK'); }
        break;
      case 'POST':
        if (path === '/pair-verify') {
          const result = pairServer.handleMessage(bodyBytes);
          if (result.establishedKeys) {
            this.verifiedSockets.add(socket);
            this.rtpSockets.setAudioSessionKey(result.establishedKeys.audioSessionKey);
            this.options.onPairVerifyEstablished?.(result.establishedKeys.peerId);
          }
          reply('200 OK', { 'Content-Type': 'application/octet-stream' }, result.replyTlv);
        } else if (path === '/feedback') {
          reply('200 OK');
        } else if (path === '/fp-setup') {
          reply(
            '501 Not Implemented',
            { 'X-Haus-FairPlay-Drm': 'unsupported' },
            'FairPlay DRM protected playback is not supported; use HAP pair-verify for ordinary encrypted sessions.',
          );
        } else {
          reply('200 OK');
        }
        break;
      case 'ANNOUNCE':
        reply('200 OK');
        break;
      case 'SETUP':
        if (this.options.requirePairVerify && !this.verifiedSockets.has(socket)) {
          reply('401 Unauthorized', { 'WWW-Authenticate': 'HAP-Pair-Verify' });
          break;
        }
        reply('200 OK', {
          Transport: `RTP/AVP/UDP;unicast;mode=record;server_port=${this.rtpSockets.audioPort};control_port=${this.rtpSockets.controlPort};timing_port=${this.rtpSockets.timingPort}`,
          Session: '1',
        });
        break;
      case 'RECORD':
        if (this.options.requirePairVerify && !this.verifiedSockets.has(socket)) {
          reply('401 Unauthorized', { 'WWW-Authenticate': 'HAP-Pair-Verify' });
          break;
        }
        this.rtpSockets.resetDecodedFrames();
        this.options.onSessionState?.('streaming');
        reply('200 OK', { 'Audio-Latency': '11025' });
        break;
      case 'SET_PARAMETER': {
        const ct = (headers['content-type'] ?? '').toLowerCase();
        if (ct.includes('text/parameters')) {
          const volMatch = /volume:\s*(-?\d+(?:\.\d+)?)/i.exec(bodyBytes.toString('utf8'));
          if (volMatch?.[1]) {
            const db = Number.parseFloat(volMatch[1]);
            if (Number.isFinite(db)) {
              this.options.onVolumePct?.(Math.round(raopDbToLinearVolume(db) * 100));
            }
          }
        }
        reply('200 OK');
        break;
      }
      case 'FLUSH':
        this.options.onSessionState?.('flushed');
        reply('200 OK');
        break;
      case 'TEARDOWN':
        this.rtpSockets.setAudioSessionKey(undefined);
        this.options.onSessionState?.('stopped');
        reply('200 OK', { 'X-Haus-Decoded-Frames': String(this.rtpSockets.decodedFrames) });
        break;
      default:
        reply('200 OK');
        break;
    }
  }

  async stop(): Promise<void> {
    await this.rtpSockets.stop();
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}
