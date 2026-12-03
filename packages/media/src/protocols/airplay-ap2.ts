/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { connect, type Socket as TcpSocket } from 'node:net';
import type { MediaNetworkTrustPolicy } from '@haus/core/media';
import { linearVolumeToRaopDb } from './airplay.js';
import { decodeTlv8, encodeTlv8, HAP_TLV } from './airplay-pairing.js';
import { decodeBplist, encodeBplist, type BplistValue } from './bplist.js';
import {
  AirPlay2AudioPacketizer,
  AP2_FRAMES_PER_PACKET,
  AP2_TARGET_SAMPLE_RATE,
  computeHapSrpClientStep,
  deriveHapSessionKey,
  HapChaChaSession,
} from './hap-srp.js';
import { assertSafeMediaHostPort, resolveAndValidateMediaHost } from './network-guard.js';

const HAP_TRANSIENT_FLAG = 0x10;
const HAP_TRANSIENT_PIN = '3939';
const BPLIST_MIME = 'application/x-apple-binary-plist';

interface RtspResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly bodyBytes: Buffer;
}

/**
 * AirPlay 2 HAP Transient Pairing + ChaCha20-Poly1305 encrypted RTSP/Event/RTP sender client.
 * Interoperates with Apple HomePod, Apple TV (open/same-network ACL), and AirPlay 2 ShairportSync.
 */
export class AirPlay2HapSenderClient {
  private tcp?: TcpSocket;
  private eventTcp?: TcpSocket;
  private audioUdp?: UdpSocket;
  private controlUdp?: UdpSocket;
  private timingUdp?: UdpSocket;
  private hapControl?: HapChaChaSession;
  private rxPlainBuf: Buffer = Buffer.alloc(0);
  private rxWaiter?: () => void;
  private requestQueue: Promise<unknown> = Promise.resolve();
  private feedbackTimer?: ReturnType<typeof setInterval>;

  private cseq = 1;
  private readonly sessionId = Math.floor(100_000_000 + Math.random() * 1_900_000_000);
  private readonly dacpId = randomBytes(8).toString('hex').toUpperCase();
  private readonly activeRemote = String(Math.floor(1_000_000_000 + Math.random() * 2_000_000_000));
  private readonly deviceMac = 'AA:BB:CC:DD:EE:FF';
  private rtspUri = '';

  private serverAudioPort = 0;
  private serverControlPort = 0;
  private reportedAudioLatencyFrames?: number;
  private audioKey32?: Buffer;
  private syncSent = false;
  private readonly packetizer: AirPlay2AudioPacketizer;

  constructor(
    private readonly host: string,
    private readonly port: number,
    inputSampleRate = 48_000,
    private readonly trustPolicy: MediaNetworkTrustPolicy = {
      allowPrivateLan: true,
      allowLoopback: true,
    },
  ) {
    assertSafeMediaHostPort(host, port, trustPolicy, 'tcp:');
    this.packetizer = new AirPlay2AudioPacketizer(inputSampleRate, this.sessionId);
  }

  private async openTcp(port: number): Promise<TcpSocket> {
    return new Promise((resolve, reject) => {
      const sock = connect({ host: this.host, port }, () => {
        sock.setNoDelay(true);
        resolve(sock);
      });
      sock.once('error', reject);
    });
  }

  private async bindUdp(): Promise<UdpSocket> {
    const sock = createSocket('udp4');
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(0, () => resolve());
    });
    return sock;
  }

  private attachControlReader(sock: TcpSocket): void {
    sock.on('data', (chunk: Buffer) => {
      try {
        const plain = this.hapControl ? this.hapControl.decrypt(chunk) : chunk;
        if (plain.byteLength > 0) {
          this.rxPlainBuf =
            this.rxPlainBuf.byteLength === 0 ? plain : Buffer.concat([this.rxPlainBuf, plain]);
          this.rxWaiter?.();
        }
      } catch {
        sock.destroy();
      }
    });
  }

  private parseNextResponse(): RtspResponse | undefined {
    const sep = Buffer.from('\r\n\r\n', 'ascii');
    const headEnd = this.rxPlainBuf.indexOf(sep);
    if (headEnd === -1) return undefined;
    const lines = this.rxPlainBuf.subarray(0, headEnd).toString('latin1').split('\r\n');
    const status = Number.parseInt((lines[0] ?? '').split(' ')[1] ?? '500', 10);
    const headers: Record<string, string> = {};
    for (let i = 1; i < lines.length; i++) {
      const idx = lines[i]!.indexOf(':');
      if (idx > 0) {
        headers[lines[i]!.slice(0, idx).trim().toLowerCase()] = lines[i]!.slice(idx + 1).trim();
      }
    }
    const contentLen = Number.parseInt(headers['content-length'] ?? '0', 10) || 0;
    const totalLen = headEnd + 4 + contentLen;
    if (this.rxPlainBuf.byteLength < totalLen) return undefined;
    const bodyBytes = Buffer.from(this.rxPlainBuf.subarray(headEnd + 4, totalLen));
    this.rxPlainBuf = this.rxPlainBuf.subarray(totalLen);
    return { status, headers, bodyBytes };
  }

  private sendRequest(
    method: string,
    uri: string,
    extraHeaders: Record<string, string> = {},
    body: Buffer = Buffer.alloc(0),
    protocol: 'HTTP/1.1' | 'RTSP/1.0' = 'RTSP/1.0',
  ): Promise<RtspResponse> {
    const run = async (): Promise<RtspResponse> => {
      const sock = this.tcp;
      if (!sock || sock.destroyed) throw new Error('airplay2_not_connected');
      const headers: Record<string, string> = {
        ...(protocol === 'RTSP/1.0'
          ? {
              CSeq: String(this.cseq++),
              'DACP-ID': this.dacpId,
              'Active-Remote': this.activeRemote,
              'Client-Instance': this.dacpId,
              'User-Agent': 'AirPlay/550.10',
            }
          : {
              'User-Agent': 'AirPlay/320.20',
              Connection: 'keep-alive',
              'X-Apple-HKP': '4',
            }),
        ...(body.byteLength > 0 ? { 'Content-Length': String(body.byteLength) } : {}),
        ...extraHeaders,
      };
      const head = [
        `${method} ${uri} ${protocol}`,
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ].join('\r\n');
      const raw = Buffer.concat([Buffer.from(head, 'utf8'), body]);
      const wire = this.hapControl ? this.hapControl.encrypt(raw) : raw;
      sock.write(wire);

      return new Promise<RtspResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          sock.off('close', onClose);
          this.rxWaiter = undefined;
          reject(new Error(`airplay2_timeout_${method}_${uri}`));
        }, 8_000);
        timer.unref();
        const onClose = () => {
          clearTimeout(timer);
          this.rxWaiter = undefined;
          reject(new Error(`airplay2_socket_closed_${method}`));
        };
        const check = () => {
          const parsed = this.parseNextResponse();
          if (parsed) {
            clearTimeout(timer);
            sock.off('close', onClose);
            this.rxWaiter = undefined;
            resolve(parsed);
          }
        };
        sock.once('close', onClose);
        this.rxWaiter = check;
        check();
      });
    };
    const next = this.requestQueue.then(run, run);
    this.requestQueue = next.catch(() => undefined);
    return next;
  }

  private async performHapTransientPairing(): Promise<Buffer> {
    await this.sendRequest(
      'POST',
      '/pair-pin-start',
      { 'Content-Type': 'application/octet-stream' },
      Buffer.alloc(0),
      'HTTP/1.1',
    ).catch(() => undefined);

    const m1 = encodeTlv8([
      [HAP_TLV.Method, Buffer.from([0x00])],
      [HAP_TLV.State, Buffer.from([0x01])],
      [HAP_TLV.Flags, Buffer.from([HAP_TRANSIENT_FLAG])],
    ]);
    const m2Resp = await this.sendRequest(
      'POST',
      '/pair-setup',
      { 'Content-Type': 'application/octet-stream' },
      m1,
      'HTTP/1.1',
    );
    if (m2Resp.status !== 200) throw new Error(`airplay2_pair_m2_http_${m2Resp.status}`);
    const m2 = decodeTlv8(m2Resp.bodyBytes);
    if (m2.get(HAP_TLV.Error)) throw new Error(`airplay2_pair_m2_err_${m2.get(HAP_TLV.Error)![0]}`);
    const salt = m2.get(HAP_TLV.Salt);
    const serverPub = m2.get(HAP_TLV.PublicKey);
    if (!salt || !serverPub) throw new Error('airplay2_pair_m2_missing_fields');

    const srp = computeHapSrpClientStep({
      username: 'Pair-Setup',
      password: HAP_TRANSIENT_PIN,
      salt,
      serverPublicKey: serverPub,
    });
    const m3 = encodeTlv8([
      [HAP_TLV.State, Buffer.from([0x03])],
      [HAP_TLV.PublicKey, srp.clientPublicKey],
      [HAP_TLV.Proof, srp.clientProof],
    ]);
    const m4Resp = await this.sendRequest(
      'POST',
      '/pair-setup',
      { 'Content-Type': 'application/octet-stream' },
      m3,
      'HTTP/1.1',
    );
    if (m4Resp.status !== 200) throw new Error(`airplay2_pair_m4_http_${m4Resp.status}`);
    const m4 = decodeTlv8(m4Resp.bodyBytes);
    if (m4.get(HAP_TLV.Error)) throw new Error(`airplay2_pair_m4_err_${m4.get(HAP_TLV.Error)![0]}`);

    const outKey = deriveHapSessionKey(
      srp.sessionKey,
      'Control-Salt',
      'Control-Write-Encryption-Key',
    );
    const inKey = deriveHapSessionKey(
      srp.sessionKey,
      'Control-Salt',
      'Control-Read-Encryption-Key',
    );
    this.hapControl = new HapChaChaSession(outKey, inKey);
    return srp.sessionKey;
  }

  private async openEventChannel(eventPort: number, sharedSecret: Buffer): Promise<void> {
    if (eventPort <= 0) return;
    const evOut = deriveHapSessionKey(sharedSecret, 'Events-Salt', 'Events-Write-Encryption-Key');
    const evIn = deriveHapSessionKey(sharedSecret, 'Events-Salt', 'Events-Read-Encryption-Key');
    const evCrypto = new HapChaChaSession(evOut, evIn);

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const sock = await this.openTcp(eventPort);
        sock.on('error', () => undefined);
        sock.on('data', (chunk: Buffer) => {
          try {
            const plain = evCrypto.decrypt(chunk);
            if (plain.byteLength > 0 && plain.subarray(0, 4).toString('ascii') === 'POST') {
              const ok = Buffer.from('RTSP/1.0 200 OK\r\nContent-Length: 0\r\n\r\n', 'ascii');
              sock.write(evCrypto.encrypt(ok));
            }
          } catch {
            // Best-effort event ack
          }
        });
        this.eventTcp = sock;
        return;
      } catch {
        if (attempt < 4) await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  async connectAndStartRecord(): Promise<{
    readonly serverAudioPort: number;
    readonly encrypted: true;
  }> {
    await resolveAndValidateMediaHost(this.host, this.port, this.trustPolicy, 'tcp:');
    const sock = await this.openTcp(this.port);
    this.tcp = sock;
    this.attachControlReader(sock);
    const localIp = sock.localAddress?.replace(/^::ffff:/, '') || '127.0.0.1';
    this.rtspUri = `rtsp://${localIp}/${this.sessionId}`;

    const [audioUdp, controlUdp, timingUdp] = await Promise.all([
      this.bindUdp(),
      this.bindUdp(),
      this.bindUdp(),
    ]);
    this.audioUdp = audioUdp;
    this.controlUdp = controlUdp;
    this.timingUdp = timingUdp;

    timingUdp.on('message', (msg, rinfo) => {
      if (msg.length < 32 || (msg[1]! & 0x7f) !== 0x52) return;
      const reply = Buffer.alloc(32);
      reply[0] = 0x80;
      reply[1] = 0xd3;
      msg.copy(reply, 2, 2, 4);
      msg.copy(reply, 8, 24, 32);
      const nowMs = Date.now();
      const ntpSec = Math.floor(nowMs / 1000) + 2208988800;
      const ntpFrac = Math.floor(((nowMs % 1000) / 1000) * 0x100000000);
      reply.writeUInt32BE(ntpSec >>> 0, 16);
      reply.writeUInt32BE(ntpFrac >>> 0, 20);
      reply.writeUInt32BE(ntpSec >>> 0, 24);
      reply.writeUInt32BE(ntpFrac >>> 0, 28);
      timingUdp.send(reply, rinfo.port, rinfo.address);
    });

    const sharedSecret = await this.performHapTransientPairing();
    const localTimingPort = timingUdp.address().port;
    const localControlPort = controlUdp.address().port;

    const phase1Body = encodeBplist({
      deviceID: this.deviceMac,
      sessionUUID: randomUUID().toUpperCase(),
      timingPort: localTimingPort,
      timingProtocol: 'NTP',
      isMultiSelectAirPlay: true,
      groupContainsGroupLeader: false,
      macAddress: this.deviceMac,
      model: 'iPhone14,3',
      name: 'Haus',
      osBuildVersion: '20F66',
      osName: 'iPhone OS',
      osVersion: '16.5',
      senderSupportsRelay: false,
      sourceVersion: '690.7.1',
      statsCollectionEnabled: false,
    });
    const phase1Res = await this.sendRequest(
      'SETUP',
      this.rtspUri,
      { 'Content-Type': BPLIST_MIME },
      phase1Body,
    );
    if (phase1Res.status !== 200) throw new Error(`airplay2_setup1_rejected_${phase1Res.status}`);
    const phase1Dict = decodeBplist(phase1Res.bodyBytes) as Record<string, BplistValue>;
    const eventPort = typeof phase1Dict?.eventPort === 'number' ? phase1Dict.eventPort : 0;
    await this.openEventChannel(eventPort, sharedSecret);

    this.audioKey32 = deriveHapSessionKey(
      sharedSecret,
      'Events-Salt',
      'Events-Write-Encryption-Key',
    );
    const phase2Body = encodeBplist({
      streams: [
        {
          audioFormat: 0x800,
          audioMode: 'default',
          controlPort: localControlPort,
          ct: 1,
          isMedia: true,
          latencyMax: 88_200,
          latencyMin: 11_025,
          shk: this.audioKey32,
          spf: AP2_FRAMES_PER_PACKET,
          sr: AP2_TARGET_SAMPLE_RATE,
          type: 0x60,
          supportsDynamicStreamID: false,
          streamConnectionID: this.sessionId,
        },
      ],
    });
    const phase2Res = await this.sendRequest(
      'SETUP',
      this.rtspUri,
      { 'Content-Type': BPLIST_MIME },
      phase2Body,
    );
    if (phase2Res.status !== 200) throw new Error(`airplay2_setup2_rejected_${phase2Res.status}`);
    const phase2Dict = decodeBplist(phase2Res.bodyBytes) as {
      streams?: Array<{ dataPort?: number; controlPort?: number }>;
    };
    const streamInfo = phase2Dict?.streams?.[0];
    this.serverAudioPort = Number(streamInfo?.dataPort ?? 0);
    this.serverControlPort = Number(streamInfo?.controlPort ?? 0);
    if (this.serverAudioPort <= 0) throw new Error('airplay2_missing_data_port');

    await this.sendRequest('POST', '/feedback').catch(() => undefined);
    const rtpInfo = `seq=${this.packetizer.currentSequence};rtptime=${this.packetizer.currentRtpTimestamp}`;
    const recordRes = await this.sendRequest('RECORD', this.rtspUri, {
      Range: 'npt=0-',
      'RTP-Info': rtpInfo,
    });
    if (recordRes.status !== 200) throw new Error(`airplay2_record_rejected_${recordRes.status}`);
    const rawLatency = Number.parseInt(String(recordRes.headers['audio-latency'] ?? ''), 10);
    if (Number.isFinite(rawLatency) && rawLatency > 0 && rawLatency <= 441_000) {
      this.reportedAudioLatencyFrames = rawLatency;
    }
    await this.sendRequest('FLUSH', this.rtspUri, { 'RTP-Info': rtpInfo }).catch(() => undefined);

    this.feedbackTimer = setInterval(() => {
      void this.sendRequest('POST', '/feedback').catch(() => undefined);
    }, 2_000);
    this.feedbackTimer.unref();

    this.sendSyncPacket(true);
    return { serverAudioPort: this.serverAudioPort, encrypted: true };
  }

  getReportedAudioLatencyMs(): number | undefined {
    if (this.reportedAudioLatencyFrames === undefined) return undefined;
    return Number(((this.reportedAudioLatencyFrames / 44_100) * 1000).toFixed(2));
  }

  private sendSyncPacket(first = false): void {
    if (!this.controlUdp || this.serverControlPort <= 0) return;
    const sync = Buffer.alloc(20);
    sync[0] = first ? 0x90 : 0x80;
    sync[1] = 0xd4;
    sync.writeUInt16BE(7, 2);
    const ts = this.packetizer.currentRtpTimestamp;
    sync.writeUInt32BE((ts - 88_200) >>> 0, 4);
    const nowMs = Date.now();
    const ntpSec = Math.floor(nowMs / 1000) + 2208988800;
    const ntpFrac = Math.floor(((nowMs % 1000) / 1000) * 0x100000000);
    sync.writeUInt32BE(ntpSec >>> 0, 8);
    sync.writeUInt32BE(ntpFrac >>> 0, 12);
    sync.writeUInt32BE(ts >>> 0, 16);
    this.controlUdp.send(sync, this.serverControlPort, this.host);
    this.syncSent = true;
  }

  sendAudioFrame(pcmFloat32Stereo: Float32Array): void {
    if (!this.audioUdp || !this.audioKey32 || this.serverAudioPort <= 0) return;
    this.packetizer.feed(pcmFloat32Stereo, this.audioKey32, (packet, seq) => {
      if (!this.syncSent || seq % 125 === 0) this.sendSyncPacket(!this.syncSent);
      this.audioUdp?.send(packet, this.serverAudioPort, this.host);
    });
  }

  async setVolumePct(volumePct: number): Promise<void> {
    const db = linearVolumeToRaopDb(Math.max(0, Math.min(1, volumePct / 100)));
    await this.sendRequest(
      'SET_PARAMETER',
      this.rtspUri,
      { 'Content-Type': 'text/parameters' },
      Buffer.from(`volume: ${db.toFixed(6)}\r\n`, 'utf8'),
    );
  }

  async close(): Promise<void> {
    if (this.feedbackTimer) {
      clearInterval(this.feedbackTimer);
      this.feedbackTimer = undefined;
    }
    if (this.tcp && !this.tcp.destroyed) {
      await this.sendRequest('TEARDOWN', this.rtspUri).catch(() => undefined);
      this.tcp.destroy();
    }
    this.tcp = undefined;
    this.eventTcp?.destroy();
    this.eventTcp = undefined;
    const udps = [this.audioUdp, this.controlUdp, this.timingUdp];
    this.audioUdp = undefined;
    this.controlUdp = undefined;
    this.timingUdp = undefined;
    await Promise.all(
      udps.map((u) => (u ? new Promise<void>((r) => u.close(() => r())) : Promise.resolve())),
    );
  }
}
