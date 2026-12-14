/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Native Tuya LAN binary protocol v3.3 / v3.4 / v3.5 client for Haus Hub.
 * Reference protocol: make-all/tuya-local & jasonacox/tinytuya (MIT).
 */

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { createConnection } from 'node:net';
import { isPrivateIpv4, type TuyaLanPort, type TuyaProtocolVersion } from '@haus/core';

export const TUYA_FRAME_PREFIX_55AA = 0x000055aa;
export const TUYA_FRAME_SUFFIX_AA55 = 0x0000aa55;
export const TUYA_FRAME_PREFIX_6699 = 0x00006699;
export const TUYA_FRAME_SUFFIX_9966 = 0x00009966;

export const TUYA_CMD_CONTROL = 0x07;
export const TUYA_CMD_DP_QUERY = 0x0a;
export const TUYA_CMD_CONTROL_NEW = 0x0d;
export const TUYA_CMD_DP_QUERY_NEW = 0x10;

const MAX_FRAME_BYTES = 8192;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeKey(localKey: string): Buffer {
  const buf = Buffer.from(localKey, 'utf8');
  if (buf.length !== 16) {
    throw new Error(`tuya_invalid_local_key_length:${buf.length}`);
  }
  return buf;
}

function encryptAesEcb(plain: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv('aes-128-ecb', key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export interface DecodedTuyaFrame {
  readonly version: TuyaProtocolVersion;
  readonly seqno: number;
  readonly cmd: number;
  readonly retcode: number;
  readonly payload: Buffer;
}

/** Encodes a Tuya LAN v3.3 (AES-ECB + CRC32), v3.4 (AES-ECB + HMAC-SHA256), or v3.5 (AES-GCM) frame. */
export function encodeTuyaFrame(params: {
  readonly version: TuyaProtocolVersion;
  readonly seqno: number;
  readonly cmd: number;
  readonly payload: Buffer;
  readonly key: Buffer;
  readonly iv?: Buffer;
}): Buffer {
  if (params.version === '3.5') {
    const iv = params.iv ?? randomBytes(12);
    const header = Buffer.alloc(18);
    header.writeUInt32BE(TUYA_FRAME_PREFIX_6699, 0);
    header.writeUInt16BE(0, 4);
    header.writeUInt32BE(params.seqno >>> 0, 6);
    header.writeUInt32BE(params.cmd >>> 0, 10);
    const cipher = createCipheriv('aes-128-gcm', params.key, iv);
    const plain = Buffer.concat([
      Buffer.from('3.5\0\0\0\0\0\0\0\0\0\0\0\0', 'binary'),
      params.payload,
    ]);
    const encLen = iv.length + plain.length + 16;
    header.writeUInt32BE(encLen, 14);
    cipher.setAAD(header.subarray(4, 18));
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(TUYA_FRAME_SUFFIX_9966, 0);
    return Buffer.concat([header, iv, encrypted, tag, tail]);
  }

  const versionHeader =
    params.version === '3.4'
      ? Buffer.from('3.4\0\0\0\0\0\0\0\0\0\0\0\0', 'binary')
      : Buffer.from('3.3\0\0\0\0\0\0\0\0\0\0\0\0', 'binary');
  const needsHeader =
    params.cmd === TUYA_CMD_CONTROL ||
    params.cmd === TUYA_CMD_CONTROL_NEW ||
    params.version === '3.4';
  const encrypted = encryptAesEcb(
    params.version === '3.4' ? Buffer.concat([versionHeader, params.payload]) : params.payload,
    params.key,
  );
  const body =
    params.version === '3.3' && needsHeader ? Buffer.concat([versionHeader, encrypted]) : encrypted;

  const trailerBytes = params.version === '3.4' ? 36 : 8;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(TUYA_FRAME_PREFIX_55AA, 0);
  header.writeUInt32BE(params.seqno >>> 0, 4);
  header.writeUInt32BE(params.cmd >>> 0, 8);
  header.writeUInt32BE(body.length + trailerBytes, 12);

  const preCheck = Buffer.concat([header, body]);
  const suffix = Buffer.alloc(4);
  suffix.writeUInt32BE(TUYA_FRAME_SUFFIX_AA55, 0);

  if (params.version === '3.4') {
    const hmac = createHmac('sha256', params.key).update(preCheck).digest();
    return Buffer.concat([preCheck, hmac, suffix]);
  }
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(preCheck), 0);
  return Buffer.concat([preCheck, crcBuf, suffix]);
}

/** Verifies framing, CRC32/HMAC-SHA256/GCM tag, and decrypts a Tuya LAN frame. */
export function decodeTuyaFrame(
  raw: Buffer,
  version: TuyaProtocolVersion,
  key: Buffer,
): DecodedTuyaFrame {
  if (raw.length < 24 || raw.length > MAX_FRAME_BYTES) {
    throw new Error('tuya_frame_invalid_length');
  }
  const prefix = raw.readUInt32BE(0);
  if (version === '3.5') {
    if (
      prefix !== TUYA_FRAME_PREFIX_6699 ||
      raw.readUInt32BE(raw.length - 4) !== TUYA_FRAME_SUFFIX_9966
    ) {
      throw new Error('tuya_v35_bad_framing');
    }
    const seqno = raw.readUInt32BE(6);
    const cmd = raw.readUInt32BE(10);
    const bodyLen = raw.readUInt32BE(14);
    if (18 + bodyLen + 4 !== raw.length || bodyLen < 28) {
      throw new Error('tuya_v35_bad_length');
    }
    const iv = raw.subarray(18, 30);
    const ciphertext = raw.subarray(30, raw.length - 20);
    const tag = raw.subarray(raw.length - 20, raw.length - 4);
    const decipher = createDecipheriv('aes-128-gcm', key, iv);
    decipher.setAAD(raw.subarray(4, 18));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const retcode = plain.length >= 4 ? plain.readUInt32BE(0) : 0;
    const payload = stripVersionHeader(plain.subarray(4));
    return { version, seqno, cmd, retcode, payload };
  }

  if (
    prefix !== TUYA_FRAME_PREFIX_55AA ||
    raw.readUInt32BE(raw.length - 4) !== TUYA_FRAME_SUFFIX_AA55
  ) {
    throw new Error('tuya_55aa_bad_framing');
  }
  const seqno = raw.readUInt32BE(4);
  const cmd = raw.readUInt32BE(8);
  const length = raw.readUInt32BE(12);
  if (16 + length !== raw.length) throw new Error('tuya_55aa_length_mismatch');

  const checkLen = version === '3.4' ? 32 : 4;
  const preCheck = raw.subarray(0, raw.length - 4 - checkLen);
  const checkSlice = raw.subarray(raw.length - 4 - checkLen, raw.length - 4);
  if (version === '3.4') {
    const expected = createHmac('sha256', key).update(preCheck).digest();
    if (!timingSafeEqual(expected, checkSlice)) throw new Error('tuya_v34_hmac_mismatch');
  } else {
    const expected = crc32(preCheck);
    if (expected !== checkSlice.readUInt32BE(0)) throw new Error('tuya_v33_crc_mismatch');
  }

  const body = raw.subarray(16, raw.length - 4 - checkLen);
  const retcode = body.length >= 4 ? body.readUInt32BE(0) : 0;
  let cipherPayload = body.subarray(4);
  if (version === '3.3' && cipherPayload.subarray(0, 3).toString('ascii') === '3.3') {
    cipherPayload = cipherPayload.subarray(15);
  }
  const plain = cipherPayload.length > 0 ? decryptAesEcb(cipherPayload, key) : Buffer.alloc(0);
  return { version, seqno, cmd, retcode, payload: stripVersionHeader(plain) };
}

function stripVersionHeader(buf: Buffer): Buffer {
  const head = buf.subarray(0, 3).toString('ascii');
  if ((head === '3.3' || head === '3.4' || head === '3.5') && buf.length >= 15) {
    return buf.subarray(15);
  }
  return buf;
}

export interface TuyaLanClientOptions {
  readonly port?: number;
  readonly timeoutMs?: number;
  readonly allowLoopback?: boolean;
}

/** Real TCP 6668 Tuya LAN transport implementing TuyaLanPort. */
export class TuyaLanClient implements TuyaLanPort {
  private readonly port: number;
  private readonly timeoutMs: number;
  private readonly allowLoopback: boolean;
  private seq = 1;

  constructor(options: TuyaLanClientOptions = {}) {
    this.port = options.port ?? 6668;
    this.timeoutMs = options.timeoutMs ?? 4_000;
    this.allowLoopback = options.allowLoopback ?? false;
  }

  async sendDps(
    ip: string,
    deviceId: string,
    localKey: string,
    version: TuyaProtocolVersion,
    dps: Readonly<Record<string, unknown>>,
  ): Promise<boolean> {
    const cmd = version === '3.4' || version === '3.5' ? TUYA_CMD_CONTROL_NEW : TUYA_CMD_CONTROL;
    const payloadObj =
      version === '3.4' || version === '3.5'
        ? { protocol: 5, t: Math.floor(Date.now() / 1000), data: { dps } }
        : { devId: deviceId, uid: deviceId, t: String(Math.floor(Date.now() / 1000)), dps };
    const reply = await this.roundTrip(ip, localKey, version, cmd, payloadObj);
    return reply.retcode === 0;
  }

  async queryDps(
    ip: string,
    deviceId: string,
    localKey: string,
    version: TuyaProtocolVersion,
  ): Promise<Readonly<Record<string, unknown>> | undefined> {
    const cmd = version === '3.4' || version === '3.5' ? TUYA_CMD_DP_QUERY_NEW : TUYA_CMD_DP_QUERY;
    const payloadObj = {
      gwId: deviceId,
      devId: deviceId,
      uid: deviceId,
      t: String(Math.floor(Date.now() / 1000)),
    };
    const reply = await this.roundTrip(ip, localKey, version, cmd, payloadObj);
    if (reply.payload.length === 0) return {};
    const parsed = JSON.parse(reply.payload.toString('utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      if (rec.dps && typeof rec.dps === 'object' && !Array.isArray(rec.dps)) {
        return rec.dps as Record<string, unknown>;
      }
      if (rec.data && typeof rec.data === 'object' && !Array.isArray(rec.data)) {
        const inner = rec.data as Record<string, unknown>;
        if (inner.dps && typeof inner.dps === 'object' && !Array.isArray(inner.dps)) {
          return inner.dps as Record<string, unknown>;
        }
      }
    }
    return {};
  }

  private async roundTrip(
    ip: string,
    localKey: string,
    version: TuyaProtocolVersion,
    cmd: number,
    payloadObj: Record<string, unknown>,
  ): Promise<DecodedTuyaFrame> {
    if (!(this.allowLoopback && (ip === '127.0.0.1' || ip === '::1')) && !isPrivateIpv4(ip)) {
      throw new Error(`tuya_lan_blocked_non_local_ip:${ip}`);
    }
    const key = normalizeKey(localKey);
    const seqno = this.seq++;
    const frame = encodeTuyaFrame({
      version,
      seqno,
      cmd,
      payload: Buffer.from(JSON.stringify(payloadObj), 'utf8'),
      key,
    });

    const rawReply = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const socket = createConnection({ host: ip, port: this.port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('tuya_lan_timeout'));
      }, this.timeoutMs);

      socket.once('connect', () => {
        socket.write(frame);
      });
      socket.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_FRAME_BYTES) {
          clearTimeout(timer);
          socket.destroy();
          reject(new Error('tuya_lan_reply_too_large'));
          return;
        }
        chunks.push(chunk);
        const joined = Buffer.concat(chunks);
        const expectedTotal =
          version === '3.5'
            ? joined.length >= 18
              ? 18 + joined.readUInt32BE(14) + 4
              : Infinity
            : joined.length >= 16
              ? 16 + joined.readUInt32BE(12)
              : Infinity;
        if (joined.length >= expectedTotal) {
          clearTimeout(timer);
          socket.end();
          resolve(joined.subarray(0, expectedTotal));
        }
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      socket.once('end', () => {
        clearTimeout(timer);
        if (chunks.length > 0) resolve(Buffer.concat(chunks));
      });
    });

    return decodeTuyaFrame(rawReply, version, key);
  }
}
