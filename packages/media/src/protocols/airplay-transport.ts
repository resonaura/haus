/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { connect, type Socket as TcpSocket } from 'node:net';
import type { MediaNetworkTrustPolicy } from '@haus/core/media';
import { linearVolumeToRaopDb } from './airplay.js';
import {
  AirPlayHapPairVerifyClient,
  openEncryptedAirPlayRtpPacket,
  sealEncryptedAirPlayRtpPacket,
  type AirPlayVerifiedSessionKeys,
} from './airplay-pairing.js';
import { assertSafeMediaHostPort, resolveAndValidateMediaHost } from './network-guard.js';

export function formatAirPlayInfoPlistXml(input: {
  readonly friendlyName: string;
  readonly deviceMacId: string;
  readonly model: string;
  readonly publicKeyHex: string;
}): string {
  const esc = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `<key>name</key><string>${esc(input.friendlyName)}</string>`,
    `<key>deviceID</key><string>${esc(input.deviceMacId)}</string>`,
    `<key>model</key><string>${esc(input.model)}</string>`,
    '<key>sourceVersion</key><string>366.0</string>',
    `<key>pk</key><data>${Buffer.from(input.publicKeyHex, 'hex').toString('base64')}</data>`,
    '<key>statusFlags</key><integer>4</integer>',
    '<key>features</key><integer>1073742336</integer>',
    '<key>pairVerifySupported</key><true/>',
    '<key>fairPlayDrmSupported</key><false/>',
    '</dict></plist>',
  ].join('');
}

export interface AirPlayRtpFrame {
  readonly sequence: number;
  readonly rtpTimestamp: number;
  readonly ssrc: number;
  readonly pcmFloat32Interleaved: Float32Array;
}

export function encodeAirPlayRtpL16Packet(input: {
  readonly sequence: number;
  readonly rtpTimestamp: number;
  readonly ssrc: number;
  readonly pcmFloat32Stereo: Float32Array;
  readonly audioSessionKey?: Buffer;
}): Buffer {
  const sampleCount = input.pcmFloat32Stereo.length;
  const header = Buffer.allocUnsafe(12);
  header[0] = 0x80; // v=2, p=0, x=0, cc=0
  header[1] = input.audioSessionKey ? 0x61 : 0x60; // 97 = ChaCha20-Poly1305 encrypted L16, 96 = open L16
  header.writeUInt16BE(input.sequence & 0xffff, 2);
  header.writeUInt32BE(input.rtpTimestamp >>> 0, 4);
  header.writeUInt32BE(input.ssrc >>> 0, 8);
  const payload = Buffer.allocUnsafe(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) {
    const clamped = Math.max(-1, Math.min(1, input.pcmFloat32Stereo[i] ?? 0));
    payload.writeInt16BE(Math.round(clamped * 32767), i * 2);
  }
  if (input.audioSessionKey) {
    return sealEncryptedAirPlayRtpPacket(header, payload, input.audioSessionKey);
  }
  return Buffer.concat([header, payload]);
}

export function parseAirPlayRtpL16Packet(pkt: Buffer, audioSessionKey?: Buffer): AirPlayRtpFrame {
  if (pkt.length < 12) throw new Error('truncated_rtp_packet');
  const version = (pkt[0]! >> 6) & 0x03;
  const payloadType = pkt[1]! & 0x7f;
  const csrcCount = pkt[0]! & 0x0f;
  if (version !== 2) throw new Error('unsupported_rtp_version');
  const headerBytes = 12 + csrcCount * 4;
  if (pkt.length < headerBytes) throw new Error('truncated_rtp_header');
  const sequence = pkt.readUInt16BE(2);
  const rtpTimestamp = pkt.readUInt32BE(4);
  const ssrc = pkt.readUInt32BE(8);

  let payloadSlice = pkt.subarray(headerBytes);
  if (payloadType === 97) {
    if (!audioSessionKey) throw new Error('encrypted_airplay_rtp_missing_session_key');
    payloadSlice = openEncryptedAirPlayRtpPacket(pkt, audioSessionKey).plainPayload;
  }

  const sampleCount = Math.floor(payloadSlice.length / 2);
  const pcm = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    pcm[i] = payloadSlice.readInt16BE(i * 2) / 32768;
  }
  return { sequence, rtpTimestamp, ssrc, pcmFloat32Interleaved: pcm };
}

/**
 * UDP RTP Audio/Control/Timing receiver sockets bound dynamically for AirPlay/RAOP receivers.
 */
export class AirPlayRtpReceiverSockets {
  private audioSock?: UdpSocket;
  private controlSock?: UdpSocket;
  private timingSock?: UdpSocket;
  public audioPort = 0;
  public controlPort = 0;
  public timingPort = 0;
  private activeAudioKey?: Buffer;
  private decodedFrameCount = 0;

  get decodedFrames(): number {
    return this.decodedFrameCount;
  }

  resetDecodedFrames(): void {
    this.decodedFrameCount = 0;
  }

  setAudioSessionKey(key32?: Buffer): void {
    this.activeAudioKey = key32;
  }

  async start(
    host: string,
    onAudioFrame?: (frame: AirPlayRtpFrame) => void,
  ): Promise<{ audioPort: number; controlPort: number; timingPort: number }> {
    await this.stop();
    const bindSock = async (): Promise<{ sock: UdpSocket; port: number }> => {
      const sock = createSocket('udp4');
      await new Promise<void>((resolve, reject) => {
        sock.once('error', reject);
        sock.bind(0, host, () => resolve());
      });
      return { sock, port: sock.address().port };
    };

    const [a, c, t] = await Promise.all([bindSock(), bindSock(), bindSock()]);
    this.audioSock = a.sock;
    this.controlSock = c.sock;
    this.timingSock = t.sock;
    this.audioPort = a.port;
    this.controlPort = c.port;
    this.timingPort = t.port;

    this.audioSock.on('message', (msg) => {
      try {
        const frame = parseAirPlayRtpL16Packet(msg, this.activeAudioKey);
        this.decodedFrameCount += Math.floor(frame.pcmFloat32Interleaved.length / 2);
        onAudioFrame?.(frame);
      } catch {
        // Ignore malformed or unauthorized encrypted UDP packets safely
      }
    });

    // Respond to standard RAOP/AirPlay NTP timing requests (PT 0x52 -> 0x53)
    this.timingSock.on('message', (msg, rinfo) => {
      if (msg.length < 32 || (msg[1]! & 0x7f) !== 0x52) return;
      const reply = Buffer.alloc(32);
      reply[0] = 0x80;
      reply[1] = 0xd3; // Marker + PT=83 (Timing Response)
      msg.copy(reply, 2, 2, 4); // sequence
      msg.copy(reply, 8, 24, 32); // reference timestamp <- sender's transmit timestamp
      const nowMs = Date.now();
      const ntpSec = Math.floor(nowMs / 1000) + 2208988800;
      const ntpFrac = Math.floor(((nowMs % 1000) / 1000) * 0x100000000);
      reply.writeUInt32BE(ntpSec >>> 0, 16);
      reply.writeUInt32BE(ntpFrac >>> 0, 20);
      reply.writeUInt32BE(ntpSec >>> 0, 24);
      reply.writeUInt32BE(ntpFrac >>> 0, 28);
      this.timingSock?.send(reply, rinfo.port, rinfo.address);
    });

    return { audioPort: a.port, controlPort: c.port, timingPort: t.port };
  }

  async stop(): Promise<void> {
    const socks = [this.audioSock, this.controlSock, this.timingSock];
    this.audioSock = undefined;
    this.controlSock = undefined;
    this.timingSock = undefined;
    this.audioPort = 0;
    this.controlPort = 0;
    this.timingPort = 0;
    await Promise.all(
      socks.map((s) =>
        s ? new Promise<void>((resolve) => s.close(() => resolve())) : Promise.resolve(),
      ),
    );
  }
}

/**
 * AirPlay/RAOP RTSP + UDP RTP sender client for verified local endpoints.
 */
export class AirPlayRtspSenderClient {
  private tcp?: TcpSocket;
  private udp?: UdpSocket;
  private timingUdp?: UdpSocket;
  private cseq = 1;
  private sequence = 1;
  private rtpTimestamp = 88200;
  private serverAudioPort = 0;
  private serverControlPort = 0;
  private serverTimingPort = 0;
  private reportedAudioLatencyFrames?: number;
  private syncSent = false;
  private verifiedSession?: AirPlayVerifiedSessionKeys;
  private readonly ssrc = Math.floor(Math.random() * 0x7fffffff) || 0x48415553;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly trustPolicy: MediaNetworkTrustPolicy = {
      allowPrivateLan: true,
      allowLoopback: true,
    },
  ) {
    assertSafeMediaHostPort(host, port, trustPolicy, 'tcp:');
  }

  private async request(
    method: string,
    path: string,
    extraHeaders: Record<string, string> = {},
    body: string | Buffer = '',
  ): Promise<{ status: number; headers: Record<string, string>; bodyBytes: Buffer; body: string }> {
    const sock = this.tcp;
    if (!sock || sock.destroyed) throw new Error('airplay_rtsp_not_connected');
    const cseq = String(this.cseq++);
    const bodyBytes = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    const req = [
      `${method} ${path} RTSP/1.0`,
      `CSeq: ${cseq}`,
      'User-Agent: Haus/1.0',
      ...(bodyBytes.byteLength > 0 ? [`Content-Length: ${bodyBytes.byteLength}`] : []),
      ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
      '',
      '',
    ].join('\r\n');

    return new Promise((resolve, reject) => {
      let acc: Buffer = Buffer.alloc(0);
      const sep = Buffer.from('\r\n\r\n', 'ascii');
      const onData = (chunk: Buffer) => {
        acc = acc.length === 0 ? chunk : Buffer.concat([acc, chunk]);
        const headEnd = acc.indexOf(sep);
        if (headEnd === -1) return;
        const head = acc.subarray(0, headEnd).toString('latin1').split('\r\n');
        const statusLine = head[0] ?? '';
        const statusCode = Number.parseInt(statusLine.split(' ')[1] ?? '500', 10);
        const hdrs: Record<string, string> = {};
        for (let i = 1; i < head.length; i++) {
          const idx = head[i]!.indexOf(':');
          if (idx > 0) {
            hdrs[head[i]!.slice(0, idx).trim().toLowerCase()] = head[i]!.slice(idx + 1).trim();
          }
        }
        const len = Number.parseInt(hdrs['content-length'] ?? '0', 10) || 0;
        if (acc.byteLength < headEnd + 4 + len) return;
        sock.off('data', onData);
        const respBytes = Buffer.from(acc.subarray(headEnd + 4, headEnd + 4 + len));
        resolve({
          status: statusCode,
          headers: hdrs,
          bodyBytes: respBytes,
          body: respBytes.toString('utf8'),
        });
      };
      sock.on('data', onData);
      sock.once('error', reject);
      sock.write(Buffer.concat([Buffer.from(req, 'utf8'), bodyBytes]));
    });
  }

  async connectAndStartRecord(options?: {
    readonly encryptedSession?: boolean;
    readonly clientId?: string;
    readonly expectedServerPublicKeyHex?: string;
  }): Promise<{ readonly serverAudioPort: number; readonly encrypted: boolean }> {
    await resolveAndValidateMediaHost(this.host, this.port, this.trustPolicy, 'tcp:');
    this.tcp = await new Promise((resolve, reject) => {
      const s = connect({ host: this.host, port: this.port }, () => {
        clearTimeout(timer);
        resolve(s);
      });
      const timer = setTimeout(() => {
        s.destroy(new Error(`airplay_tcp_connect_timeout:${this.host}:${this.port}`));
      }, 3_000);
      timer.unref?.();
      s.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    const udp = createSocket('udp4');
    await new Promise<void>((resolve, reject) => {
      udp.once('error', reject);
      udp.bind(0, () => resolve());
    });
    this.udp = udp;
    const timingUdp = createSocket('udp4');
    await new Promise<void>((resolve, reject) => {
      timingUdp.once('error', reject);
      timingUdp.bind(0, () => resolve());
    });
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
    this.timingUdp = timingUdp;
    const localControlPort = udp.address().port;
    const localTimingPort = timingUdp.address().port;

    await this.request('OPTIONS', '*');
    if (options?.encryptedSession) {
      const pairClient = new AirPlayHapPairVerifyClient(
        options.clientId ?? 'haus-airplay-sender',
        undefined,
        options.expectedServerPublicKeyHex,
      );
      const m2Res = await this.request(
        'POST',
        '/pair-verify',
        { 'Content-Type': 'application/octet-stream' },
        pairClient.buildM1(),
      );
      if (m2Res.status !== 200) throw new Error(`airplay_pair_verify_m2_http_${m2Res.status}`);
      const { m3Tlv, serverId } = pairClient.processM2AndBuildM3(m2Res.bodyBytes);
      const m4Res = await this.request(
        'POST',
        '/pair-verify',
        { 'Content-Type': 'application/octet-stream' },
        m3Tlv,
      );
      if (m4Res.status !== 200) throw new Error(`airplay_pair_verify_m4_http_${m4Res.status}`);
      this.verifiedSession = pairClient.finishM4(m4Res.bodyBytes, serverId);
    }

    const sdp = [
      'v=0',
      `o=Haus 1 0 IN IP4 ${this.host}`,
      's=Haus',
      `c=IN IP4 ${this.host}`,
      't=0 0',
      'm=audio 0 RTP/AVP 96',
      'a=rtpmap:96 L16/44100/2',
      'a=fmtp:96 352 0 16 40 10 14 2 255 0 0 44100',
      '',
    ].join('\r\n');
    await this.request(
      'ANNOUNCE',
      `rtsp://${this.host}/1`,
      { 'Content-Type': 'application/sdp' },
      sdp,
    );
    const setupRes = await this.request('SETUP', `rtsp://${this.host}/1`, {
      Transport: `RTP/AVP/UDP;unicast;interleaved=0-1;mode=record;control_port=${localControlPort};timing_port=${localTimingPort}`,
    });
    if (setupRes.status !== 200) {
      throw new Error(`airplay_setup_rejected_${setupRes.status}`);
    }
    const recordHeaders: Record<string, string> = {
      Range: 'npt=0-',
      'RTP-Info': `seq=${this.sequence};rtptime=${this.rtpTimestamp}`,
    };
    if (setupRes.headers.session) recordHeaders.Session = setupRes.headers.session;
    const tr = setupRes.headers.transport ?? '';
    const portMatch = /server_port=(\d+)/i.exec(tr);
    const ctrlMatch = /control_port=(\d+)/i.exec(tr);
    const timeMatch = /timing_port=(\d+)/i.exec(tr);
    this.serverAudioPort = portMatch?.[1] ? Number.parseInt(portMatch[1], 10) : 6000;
    this.serverControlPort = ctrlMatch?.[1] ? Number.parseInt(ctrlMatch[1], 10) : 0;
    this.serverTimingPort = timeMatch?.[1] ? Number.parseInt(timeMatch[1], 10) : 0;
    this.syncSent = false;
    const recordRes = await this.request('RECORD', `rtsp://${this.host}/1`, recordHeaders);
    if (recordRes.status !== 200) {
      throw new Error(`airplay_record_rejected_${recordRes.status}`);
    }
    const rawLatency = Number.parseInt(String(recordRes.headers['audio-latency'] ?? ''), 10);
    if (Number.isFinite(rawLatency) && rawLatency > 0 && rawLatency <= 441_000) {
      this.reportedAudioLatencyFrames = rawLatency;
    }
    this.sendSyncPacket(true);
    return { serverAudioPort: this.serverAudioPort, encrypted: Boolean(this.verifiedSession) };
  }

  getReportedAudioLatencyMs(): number | undefined {
    if (this.reportedAudioLatencyFrames === undefined) return undefined;
    return Number(((this.reportedAudioLatencyFrames / 44_100) * 1000).toFixed(2));
  }

  private sendSyncPacket(first = false): void {
    if (!this.udp || this.serverControlPort <= 0) return;
    const sync = Buffer.alloc(20);
    sync[0] = first ? 0x90 : 0x80; // extension bit marks initial sync
    sync[1] = 0xd4; // Marker + PT=84 (RAOP Sync)
    sync.writeUInt16BE(7, 2);
    const latencyFrames = 88200; // standard 2.0s RAOP sync reference
    sync.writeUInt32BE((this.rtpTimestamp - latencyFrames) >>> 0, 4);
    const nowMs = Date.now();
    const ntpSec = Math.floor(nowMs / 1000) + 2208988800;
    const ntpFrac = Math.floor(((nowMs % 1000) / 1000) * 0x100000000);
    sync.writeUInt32BE(ntpSec >>> 0, 8);
    sync.writeUInt32BE(ntpFrac >>> 0, 12);
    sync.writeUInt32BE(this.rtpTimestamp >>> 0, 16);
    this.udp.send(sync, this.serverControlPort, this.host);
    this.syncSent = true;
  }

  async sendControlRequest(
    method: string,
    path: string,
    extraHeaders: Record<string, string> = {},
    body: string | Buffer = '',
  ): Promise<{ status: number; headers: Record<string, string>; bodyBytes: Buffer; body: string }> {
    return this.request(method, path, extraHeaders, body);
  }

  sendAudioFrame(pcmFloat32Stereo: Float32Array): void {
    if (!this.udp || this.serverAudioPort <= 0) return;
    if (!this.syncSent || this.sequence % 125 === 0) {
      this.sendSyncPacket(!this.syncSent);
    }
    // Standard RAOP/AirPlay audio frame size is 352 stereo frames (1420-byte RTP packet < 1500 MTU)
    const maxStereoSamplesPerPacket = 352 * 2;
    for (let offset = 0; offset < pcmFloat32Stereo.length; offset += maxStereoSamplesPerPacket) {
      const slice = pcmFloat32Stereo.subarray(
        offset,
        Math.min(pcmFloat32Stereo.length, offset + maxStereoSamplesPerPacket),
      );
      const pkt = encodeAirPlayRtpL16Packet({
        sequence: this.sequence++,
        rtpTimestamp: this.rtpTimestamp,
        ssrc: this.ssrc,
        pcmFloat32Stereo: slice,
        audioSessionKey: this.verifiedSession?.audioSessionKey,
      });
      this.rtpTimestamp += Math.floor(slice.length / 2);
      this.udp.send(pkt, this.serverAudioPort, this.host);
    }
  }

  async setVolumePct(volumePct: number): Promise<void> {
    const db = linearVolumeToRaopDb(Math.max(0, Math.min(1, volumePct / 100)));
    await this.request(
      'SET_PARAMETER',
      `rtsp://${this.host}/1`,
      { 'Content-Type': 'text/parameters' },
      `volume: ${db.toFixed(6)}\r\n`,
    );
  }

  async close(): Promise<void> {
    if (this.tcp && !this.tcp.destroyed) {
      await this.request('TEARDOWN', `rtsp://${this.host}/1`).catch(() => undefined);
      this.tcp.destroy();
    }
    this.tcp = undefined;
    if (this.udp) {
      const u = this.udp;
      this.udp = undefined;
      await new Promise<void>((resolve) => u.close(() => resolve()));
    }
    if (this.timingUdp) {
      const t = this.timingUdp;
      this.timingUdp = undefined;
      await new Promise<void>((resolve) => t.close(() => resolve()));
    }
  }
}
