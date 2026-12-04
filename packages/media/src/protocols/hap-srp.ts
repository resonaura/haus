/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

// RFC 5054 Appendix A.4 3072-bit safe prime used by Apple HomeKit / AirPlay 2 HAP SRP-6a.
const HAP_SRP_N_HEX =
  'ffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74' +
  '020bbea63b139b22514a08798e3404ddef9519b3cd3a431b302b0a6df25f1437' +
  '4fe1356d6d51c245e485b576625e7ec6f44c42e9a637ed6b0bff5cb6f406b7ed' +
  'ee386bfb5a899fa5ae9f24117c4b1fe649286651ece45b3dc2007cb8a163bf05' +
  '98da48361c55d39a69163fa8fd24cf5f83655d23dca3ad961c62f356208552bb' +
  '9ed529077096966d670c354e4abc9804f1746c08ca18217c32905e462e36ce3b' +
  'e39e772c180e86039b2783a2ec07a28fb5c55df06f4c52c9de2bcbf695581718' +
  '3995497cea956ae515d2261898fa051015728e5a8aaac42dad33170d04507a33' +
  'a85521abdf1cba64ecfb850458dbef0a8aea71575d060c7db3970f85a6e1e4c7' +
  'abf5ae8cdb0933d71e8c94e04a25619dcee3d2261ad2ee6bf12ffa06d98a0864' +
  'd87602733ec86a64521f2b18177b200cbbe117577a615d6c770988c0bad946e2' +
  '08e24fa074e5ab3143db5bfce0fd108e4b82d120a93ad2caffffffffffffffff';

const HAP_SRP_N = BigInt(`0x${HAP_SRP_N_HEX}`);
const HAP_SRP_G = 5n;
const HAP_SRP_N_BYTES = 384;

function sha512(...parts: readonly Buffer[]): Buffer {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
}

function bytesToBigInt(buf: Uint8Array): bigint {
  if (buf.byteLength === 0) return 0n;
  return BigInt(`0x${Buffer.from(buf).toString('hex')}`);
}

function bigIntToBytes(val: bigint, padLen?: number): Buffer {
  let hex = val.toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  const raw = Buffer.from(hex, 'hex');
  if (!padLen || raw.length >= padLen) return raw;
  const out = Buffer.alloc(padLen, 0);
  raw.copy(out, padLen - raw.length);
  return out;
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

export interface HapSrpClientResult {
  readonly clientPublicKey: Buffer;
  readonly clientProof: Buffer;
  readonly expectedServerProof: Buffer;
  readonly sessionKey: Buffer;
}

/**
 * Pure-TypeScript RFC 5054 3072-bit SRP-6a (SHA-512) client step for Apple HAP / AirPlay 2.
 */
export function computeHapSrpClientStep(input: {
  readonly username: string;
  readonly password: string;
  readonly salt: Uint8Array;
  readonly serverPublicKey: Uint8Array;
  readonly clientSecret?: Uint8Array;
}): HapSrpClientResult {
  const B = bytesToBigInt(input.serverPublicKey);
  if (B % HAP_SRP_N === 0n) throw new Error('hap_srp_invalid_server_public_key');

  const nBuf = bigIntToBytes(HAP_SRP_N, HAP_SRP_N_BYTES);
  const gPadded = bigIntToBytes(HAP_SRP_G, HAP_SRP_N_BYTES);
  const k = bytesToBigInt(sha512(nBuf, gPadded));

  const secretBytes = input.clientSecret ? Buffer.from(input.clientSecret) : randomBytes(32);
  const a = bytesToBigInt(secretBytes);
  const A = modPow(HAP_SRP_G, a, HAP_SRP_N);
  const aBuf = bigIntToBytes(A);
  const aPadded = bigIntToBytes(A, HAP_SRP_N_BYTES);
  const bBuf = bigIntToBytes(B);
  const bPadded = bigIntToBytes(B, HAP_SRP_N_BYTES);

  const u = bytesToBigInt(sha512(aPadded, bPadded));
  if (u === 0n) throw new Error('hap_srp_zero_scrambling_param');

  const saltBuf = Buffer.from(input.salt);
  const userBuf = Buffer.from(input.username, 'utf8');
  const inner = sha512(Buffer.from(`${input.username}:${input.password}`, 'utf8'));
  const x = bytesToBigInt(sha512(saltBuf, inner));

  const v = modPow(HAP_SRP_G, x, HAP_SRP_N);
  const kv = (k * v) % HAP_SRP_N;
  const base = (((B - kv) % HAP_SRP_N) + HAP_SRP_N) % HAP_SRP_N;
  const exp = a + u * x;
  const S = modPow(base, exp, HAP_SRP_N);
  const sessionKey = sha512(bigIntToBytes(S));

  const hN = sha512(nBuf);
  const hG = sha512(bigIntToBytes(HAP_SRP_G));
  const hXor = Buffer.alloc(hN.length);
  for (let i = 0; i < hN.length; i++) hXor[i] = hN[i]! ^ hG[i]!;
  const hUser = sha512(userBuf);

  const clientProof = sha512(hXor, hUser, saltBuf, aBuf, bBuf, sessionKey);
  const expectedServerProof = sha512(aBuf, clientProof, sessionKey);

  return {
    clientPublicKey: aBuf,
    clientProof,
    expectedServerProof,
    sessionKey,
  };
}

export function deriveHapSessionKey(sharedSecret: Uint8Array, salt: string, info: string): Buffer {
  return Buffer.from(
    hkdfSync(
      'sha512',
      Buffer.from(sharedSecret),
      Buffer.from(salt, 'ascii'),
      Buffer.from(info, 'ascii'),
      32,
    ),
  );
}

function makeCounterNonce12(counter: bigint): Buffer {
  const nonce = Buffer.alloc(12, 0);
  nonce.writeBigUInt64LE(counter, 4);
  return nonce;
}

/**
 * HAP IP Session ChaCha20-Poly1305 framing (1024-byte max chunks, 2-byte LE length AAD + 16-byte tag).
 */
export class HapChaChaSession {
  private static readonly MAX_FRAME = 1024;
  private outCounter = 0n;
  private inCounter = 0n;
  private rxBuf: Buffer = Buffer.alloc(0);

  constructor(
    private readonly outKey32: Buffer,
    private readonly inKey32: Buffer,
  ) {}

  encrypt(plaintext: Buffer): Buffer {
    const parts: Buffer[] = [];
    let offset = 0;
    while (offset < plaintext.byteLength) {
      const chunk = plaintext.subarray(
        offset,
        Math.min(plaintext.byteLength, offset + HapChaChaSession.MAX_FRAME),
      );
      offset += chunk.byteLength;
      const lenHdr = Buffer.alloc(2);
      lenHdr.writeUInt16LE(chunk.byteLength, 0);
      const nonce = makeCounterNonce12(this.outCounter++);
      const cipher = createCipheriv('chacha20-poly1305', this.outKey32, nonce, {
        authTagLength: 16,
      });
      cipher.setAAD(lenHdr);
      const ct = Buffer.concat([cipher.update(chunk), cipher.final()]);
      parts.push(lenHdr, ct, cipher.getAuthTag());
    }
    return Buffer.concat(parts);
  }

  decrypt(incoming: Buffer): Buffer {
    this.rxBuf = this.rxBuf.byteLength === 0 ? incoming : Buffer.concat([this.rxBuf, incoming]);
    const out: Buffer[] = [];
    while (this.rxBuf.byteLength >= 2) {
      const lenHdr = this.rxBuf.subarray(0, 2);
      const bodyLen = lenHdr.readUInt16LE(0);
      const total = 2 + bodyLen + 16;
      if (this.rxBuf.byteLength < total) break;
      const ct = this.rxBuf.subarray(2, 2 + bodyLen);
      const tag = this.rxBuf.subarray(2 + bodyLen, total);
      this.rxBuf = this.rxBuf.subarray(total);
      const nonce = makeCounterNonce12(this.inCounter++);
      const decipher = createDecipheriv('chacha20-poly1305', this.inKey32, nonce, {
        authTagLength: 16,
      });
      decipher.setAAD(lenHdr);
      decipher.setAuthTag(tag);
      out.push(decipher.update(ct), decipher.final());
    }
    return Buffer.concat(out);
  }
}

export const AP2_TARGET_SAMPLE_RATE = 44_100;
export const AP2_FRAMES_PER_PACKET = 352;

/**
 * Stateful 48kHz -> 44.1kHz linear stereo resampler + 352-frame Big-Endian L16 packetizer
 * with AirPlay 2 ChaCha20-Poly1305 authenticated encryption (`aad = hdr[4..12]`, 8-byte trailer nonce).
 */
export class AirPlay2AudioPacketizer {
  private audioNonceCounter = 0n;
  private sequence = 1;
  private rtpTimestamp = 88_200;
  private firstPacket = true;
  private resampleFrac = 0;
  private prevL = 0;
  private prevR = 0;
  private hasPrev = false;
  private readonly pending = new Float32Array(AP2_FRAMES_PER_PACKET * 2);
  private pendingCount = 0;

  constructor(
    private readonly inputSampleRate: number,
    private readonly ssrc: number,
  ) {}

  get currentSequence(): number {
    return this.sequence;
  }

  get currentRtpTimestamp(): number {
    return this.rtpTimestamp;
  }

  feed(
    pcmFloat32Stereo: Float32Array,
    audioKey32: Buffer,
    onPacket: (packet: Buffer, seq: number, rtpTimestamp: number) => void,
  ): void {
    const inFrames = Math.floor(pcmFloat32Stereo.length / 2);
    if (inFrames <= 0) return;

    const emit = () => {
      const hdr = Buffer.allocUnsafe(12);
      hdr[0] = 0x80;
      hdr[1] = this.firstPacket ? 0xe0 : 0x60;
      this.firstPacket = false;
      hdr.writeUInt16BE(this.sequence & 0xffff, 2);
      hdr.writeUInt32BE(this.rtpTimestamp >>> 0, 4);
      hdr.writeUInt32BE(this.ssrc >>> 0, 8);

      const pcm = Buffer.allocUnsafe(AP2_FRAMES_PER_PACKET * 4);
      for (let i = 0; i < AP2_FRAMES_PER_PACKET * 2; i++) {
        const clamped = Math.max(-1, Math.min(1, this.pending[i] ?? 0));
        pcm.writeInt16BE(Math.round(clamped * 32767), i * 2);
      }

      const nonce12 = Buffer.alloc(12, 0);
      nonce12.writeBigUInt64LE(this.audioNonceCounter++, 4);
      const cipher = createCipheriv('chacha20-poly1305', audioKey32, nonce12, {
        authTagLength: 16,
      });
      cipher.setAAD(hdr.subarray(4, 12));
      const ct = Buffer.concat([cipher.update(pcm), cipher.final()]);
      const packet = Buffer.concat([hdr, ct, cipher.getAuthTag(), nonce12.subarray(4, 12)]);

      const seq = this.sequence;
      const ts = this.rtpTimestamp;
      this.sequence = (this.sequence + 1) & 0xffff;
      this.rtpTimestamp = (this.rtpTimestamp + AP2_FRAMES_PER_PACKET) >>> 0;
      this.pendingCount = 0;
      onPacket(packet, seq, ts);
    };

    const push = (l: number, r: number) => {
      const idx = this.pendingCount * 2;
      this.pending[idx] = l;
      this.pending[idx + 1] = r;
      this.pendingCount++;
      if (this.pendingCount >= AP2_FRAMES_PER_PACKET) emit();
    };

    if (this.inputSampleRate === AP2_TARGET_SAMPLE_RATE) {
      for (let f = 0; f < inFrames; f++)
        push(pcmFloat32Stereo[f * 2]!, pcmFloat32Stereo[f * 2 + 1]!);
      return;
    }

    const step = this.inputSampleRate / AP2_TARGET_SAMPLE_RATE;
    let pos = this.resampleFrac;
    while (pos < inFrames) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const l0 =
        i0 < 0 ? (this.hasPrev ? this.prevL : pcmFloat32Stereo[0]!) : pcmFloat32Stereo[i0 * 2]!;
      const r0 =
        i0 < 0 ? (this.hasPrev ? this.prevR : pcmFloat32Stereo[1]!) : pcmFloat32Stereo[i0 * 2 + 1]!;
      const i1 = Math.min(inFrames - 1, i0 + 1);
      push(
        l0 + (pcmFloat32Stereo[i1 * 2]! - l0) * frac,
        r0 + (pcmFloat32Stereo[i1 * 2 + 1]! - r0) * frac,
      );
      pos += step;
    }
    this.resampleFrac = pos - inFrames;
    this.prevL = pcmFloat32Stereo[(inFrames - 1) * 2]!;
    this.prevR = pcmFloat32Stereo[(inFrames - 1) * 2 + 1]!;
    this.hasPrev = true;
  }
}
