/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFileSync } from 'node:child_process';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer, type Server as TcpServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AirPlay2HapSenderClient,
  computeHapSrpClientStep,
  decodeBplist,
  decodeTlv8,
  deriveHapSessionKey,
  encodeBplist,
  encodeTlv8,
  HAP_TLV,
  HapChaChaSession,
} from '../../src/protocols/index.js';

// Independent minimal RFC 5054 3072-bit SRP-6a Server for unit test verification (PIN "3939")
const N_HEX =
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
const N = BigInt(`0x${N_HEX}`);
const G = 5n;

function sha512(...parts: readonly Buffer[]): Buffer {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
}

function toBytes(v: bigint, pad?: number): Buffer {
  let hex = v.toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  const raw = Buffer.from(hex, 'hex');
  if (!pad || raw.length >= pad) return raw;
  const out = Buffer.alloc(pad, 0);
  raw.copy(out, pad - raw.length);
  return out;
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let r = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) r = (r * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return r;
}

function createTestSrpServer(username: string, pin: string) {
  const salt = randomBytes(16);
  const b = BigInt(`0x${randomBytes(32).toString('hex')}`);
  const k = BigInt(`0x${sha512(toBytes(N, 384), toBytes(G, 384)).toString('hex')}`);
  const x = BigInt(
    `0x${sha512(salt, sha512(Buffer.from(`${username}:${pin}`, 'utf8'))).toString('hex')}`,
  );
  const v = modPow(G, x, N);
  const B = (k * v + modPow(G, b, N)) % N;
  const pubB = toBytes(B);

  return {
    salt,
    publicKey: pubB,
    verify(clientPub: Buffer, clientProof: Buffer): { serverProof: Buffer; sessionKey: Buffer } {
      const A = BigInt(`0x${clientPub.toString('hex')}`);
      const u = BigInt(`0x${sha512(toBytes(A, 384), toBytes(B, 384)).toString('hex')}`);
      const S = modPow((A * modPow(v, u, N)) % N, b, N);
      const K = sha512(toBytes(S));
      const hN = sha512(toBytes(N, 384));
      const hG = sha512(toBytes(G));
      const hXor = Buffer.alloc(hN.length);
      for (let i = 0; i < hN.length; i++) hXor[i] = hN[i]! ^ hG[i]!;
      const expectedM1 = sha512(
        hXor,
        sha512(Buffer.from(username, 'utf8')),
        salt,
        clientPub,
        pubB,
        K,
      );
      if (!expectedM1.equals(clientProof)) throw new Error('server_srp_m1_mismatch');
      return { serverProof: sha512(clientPub, clientProof, K), sessionKey: K };
    },
  };
}

describe('AirPlay 2 HAP Transient Pairing, bplist00, and ChaCha20 RTP streaming', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0)
      await cleanups
        .pop()?.()
        .catch(() => undefined);
  });

  it('encodes and decodes Apple bplist00 payloads matching native macOS/Python plist parsers', () => {
    const shk = randomBytes(32);
    const payload = {
      deviceID: 'AA:BB:CC:DD:EE:FF',
      timingPort: 54321,
      isMultiSelectAirPlay: true,
      statsCollectionEnabled: false,
      streams: [
        {
          audioFormat: 0x800,
          ct: 1,
          latencyMax: 88200,
          shk,
          spf: 352,
          sr: 44100,
          type: 0x60,
        },
      ],
    };
    const encoded = encodeBplist(payload);
    expect(encoded.subarray(0, 8).toString('ascii')).toBe('bplist00');
    const decoded = decodeBplist(encoded) as Record<string, unknown>;
    expect(decoded.deviceID).toBe('AA:BB:CC:DD:EE:FF');
    expect(decoded.timingPort).toBe(54321);
    expect(decoded.isMultiSelectAirPlay).toBe(true);
    expect(decoded.statsCollectionEnabled).toBe(false);
    const streams = decoded.streams as Array<Record<string, unknown>>;
    expect(streams[0]!.sr).toBe(44100);
    expect(Buffer.from(streams[0]!.shk as Uint8Array).equals(shk)).toBe(true);

    if (process.platform === 'darwin') {
      const xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], {
        input: encoded,
        encoding: 'utf8',
      });
      expect(xml).toContain('<key>timingPort</key>');
      expect(xml).toContain('<integer>54321</integer>');
      expect(xml).toContain('<integer>44100</integer>');
    }
  });

  it('completes RFC 5054 3072-bit HAP SRP-6a transient proof with PIN 3939', () => {
    const srv = createTestSrpServer('Pair-Setup', '3939');
    const cli = computeHapSrpClientStep({
      username: 'Pair-Setup',
      password: '3939',
      salt: srv.salt,
      serverPublicKey: srv.publicKey,
    });
    const verified = srv.verify(cli.clientPublicKey, cli.clientProof);
    expect(verified.sessionKey.equals(cli.sessionKey)).toBe(true);
    expect(verified.serverProof.equals(cli.expectedServerProof)).toBe(true);
  });

  it('runs full AirPlay2HapSenderClient pairing, encrypted SETUP/RECORD, 48k->44.1k resampling, and ChaCha20 RTP decryption', async () => {
    const srpSrv = createTestSrpServer('Pair-Setup', '3939');
    let serverCrypto: HapChaChaSession | undefined;
    let audioKey32: Buffer | undefined;
    let eventConnected = false;
    const methodsSeen: string[] = [];

    const audioUdp = createSocket('udp4');
    await new Promise<void>((r) => audioUdp.bind(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise((r) => audioUdp.close(() => r())));
    const audioPort = audioUdp.address().port;

    const controlUdp = createSocket('udp4');
    await new Promise<void>((r) => controlUdp.bind(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise((r) => controlUdp.close(() => r())));
    const controlPort = controlUdp.address().port;

    const eventSrv: TcpServer = createServer((sock) => {
      eventConnected = true;
      sock.on('error', () => undefined);
    });
    await new Promise<void>((r) => eventSrv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise((r) => eventSrv.close(() => r())));
    const eventPort = (eventSrv.address() as { port: number }).port;

    const decryptedSamples: number[] = [];
    audioUdp.on('message', (pkt) => {
      if (!audioKey32 || pkt.length < 12 + 16 + 8) return;
      const hdr = pkt.subarray(0, 12);
      const nonce8 = pkt.subarray(pkt.length - 8);
      const tag = pkt.subarray(pkt.length - 24, pkt.length - 8);
      const ct = pkt.subarray(12, pkt.length - 24);
      const nonce12 = Buffer.alloc(12, 0);
      nonce8.copy(nonce12, 4);
      const dec = createDecipheriv('chacha20-poly1305', audioKey32, nonce12, { authTagLength: 16 });
      dec.setAAD(hdr.subarray(4, 12));
      dec.setAuthTag(tag);
      const plain = Buffer.concat([dec.update(ct), dec.final()]);
      for (let i = 0; i < plain.length; i += 2) {
        decryptedSamples.push(plain.readInt16BE(i) / 32768);
      }
    });

    const rtspSrv: TcpServer = createServer((sock) => {
      let buf: Buffer = Buffer.alloc(0);
      const writeResp = (
        status: string,
        headers: Record<string, string>,
        body: Buffer = Buffer.alloc(0),
        proto = 'RTSP/1.0',
      ) => {
        const raw = Buffer.concat([
          Buffer.from(
            [
              `${proto} ${status}`,
              ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
              `Content-Length: ${body.length}`,
              '',
              '',
            ].join('\r\n'),
            'utf8',
          ),
          body,
        ]);
        sock.write(serverCrypto ? serverCrypto.encrypt(raw) : raw);
      };

      sock.on('data', (chunk: Buffer) => {
        const plain = serverCrypto ? serverCrypto.decrypt(chunk) : chunk;
        buf = Buffer.concat([buf, plain]);
        while (true) {
          const sep = buf.indexOf('\r\n\r\n');
          if (sep === -1) break;
          const headLines = buf.subarray(0, sep).toString('latin1').split('\r\n');
          const [method, uri] = (headLines[0] ?? '').split(' ');
          const hdrs: Record<string, string> = {};
          for (let i = 1; i < headLines.length; i++) {
            const c = headLines[i]!.indexOf(':');
            if (c > 0)
              hdrs[headLines[i]!.slice(0, c).trim().toLowerCase()] = headLines[i]!.slice(
                c + 1,
              ).trim();
          }
          const len = Number.parseInt(hdrs['content-length'] ?? '0', 10) || 0;
          if (buf.length < sep + 4 + len) break;
          const body = Buffer.from(buf.subarray(sep + 4, sep + 4 + len));
          buf = buf.subarray(sep + 4 + len);
          methodsSeen.push(`${method} ${uri}`);

          const cseqHdr: Record<string, string> = hdrs.cseq ? { CSeq: hdrs.cseq } : {};
          if (uri === '/pair-pin-start') {
            writeResp('200 OK', {}, Buffer.alloc(0), 'HTTP/1.1');
          } else if (uri === '/pair-setup') {
            const tlv = decodeTlv8(body);
            const st = tlv.get(HAP_TLV.State)?.[0];
            if (st === 1) {
              expect(tlv.get(HAP_TLV.Flags)?.[0]).toBe(0x10);
              const m2 = encodeTlv8([
                [HAP_TLV.State, Buffer.from([2])],
                [HAP_TLV.Salt, srpSrv.salt],
                [HAP_TLV.PublicKey, srpSrv.publicKey],
              ]);
              writeResp('200 OK', { 'Content-Type': 'application/octet-stream' }, m2, 'HTTP/1.1');
            } else if (st === 3) {
              const verified = srpSrv.verify(tlv.get(HAP_TLV.PublicKey)!, tlv.get(HAP_TLV.Proof)!);
              const m4 = encodeTlv8([
                [HAP_TLV.State, Buffer.from([4])],
                [HAP_TLV.Proof, verified.serverProof],
              ]);
              writeResp('200 OK', { 'Content-Type': 'application/octet-stream' }, m4, 'HTTP/1.1');
              const readKey = deriveHapSessionKey(
                verified.sessionKey,
                'Control-Salt',
                'Control-Write-Encryption-Key',
              );
              const writeKey = deriveHapSessionKey(
                verified.sessionKey,
                'Control-Salt',
                'Control-Read-Encryption-Key',
              );
              serverCrypto = new HapChaChaSession(writeKey, readKey);
            }
          } else if (method === 'SETUP') {
            const reqDict = decodeBplist(body) as Record<string, unknown>;
            if (Array.isArray(reqDict.streams)) {
              const s0 = reqDict.streams[0] as Record<string, unknown>;
              audioKey32 = Buffer.from(s0.shk as Uint8Array);
              const resp = encodeBplist({
                streams: [{ dataPort: audioPort, controlPort, type: 0x60 }],
              });
              writeResp(
                '200 OK',
                { ...cseqHdr, 'Content-Type': 'application/x-apple-binary-plist' },
                resp,
              );
            } else {
              const resp = encodeBplist({ eventPort, timingPort: controlPort });
              writeResp(
                '200 OK',
                { ...cseqHdr, 'Content-Type': 'application/x-apple-binary-plist' },
                resp,
              );
            }
          } else {
            writeResp('200 OK', cseqHdr);
          }
        }
      });
    });

    await new Promise<void>((r) => rtspSrv.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise((r) => rtspSrv.close(() => r())));
    const rtspPort = (rtspSrv.address() as { port: number }).port;

    const client = new AirPlay2HapSenderClient('127.0.0.1', rtspPort, 48_000);
    cleanups.push(() => client.close());
    const conn = await client.connectAndStartRecord();
    expect(conn.encrypted).toBe(true);
    expect(conn.serverAudioPort).toBe(audioPort);
    expect(eventConnected).toBe(true);

    // Feed 100ms of 48kHz stereo 440Hz sine (4800 frames -> ~4410 frames @ 44.1kHz -> 12 packets of 352 frames)
    const pcm48 = new Float32Array(4800 * 2);
    for (let f = 0; f < 4800; f++) {
      const s = Math.sin((2 * Math.PI * 440 * f) / 48_000) * 0.5;
      pcm48[f * 2] = s;
      pcm48[f * 2 + 1] = s;
    }
    client.sendAudioFrame(pcm48);
    await new Promise((r) => setTimeout(r, 80));

    expect(methodsSeen.some((m) => m.startsWith('RECORD '))).toBe(true);
    expect(methodsSeen.some((m) => m.startsWith('FLUSH '))).toBe(true);
    // 12 packets * 352 stereo frames * 2 channels = 8448 decrypted PCM samples
    expect(decryptedSamples.length).toBeGreaterThanOrEqual(12 * 352 * 2);
    const rms = Math.sqrt(
      decryptedSamples.reduce((acc, v) => acc + v * v, 0) / decryptedSamples.length,
    );
    expect(rms).toBeGreaterThan(0.25);
  });
});
