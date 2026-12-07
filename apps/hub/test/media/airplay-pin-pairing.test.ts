/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer, type Server as TcpServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AirPlayHapPairVerifyServer,
  decodeBplist,
  decodeTlv8,
  encodeBplist,
  encodeTlv8,
  HAP_PAIR_ERROR,
  HAP_TLV,
  HapChaChaSession,
} from '@haus/media';
import { HubMediaService } from '../../src/media/media.service.js';
import { createMediaHttpHarness } from './test-harness.js';

const SRP_N = BigInt(
  '0xffffffffffffffffc90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74' +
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
    '08e24fa074e5ab3143db5bfce0fd108e4b82d120a93ad2caffffffffffffffff',
);
const SRP_G = 5n;
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

const sha512 = (...parts: Buffer[]) => {
  const h = createHash('sha512');
  for (const p of parts) h.update(p);
  return h.digest();
};
const toBig = (b: Uint8Array) => BigInt(`0x${Buffer.from(b).toString('hex')}`);
const toBytes = (v: bigint, pad?: number) => {
  let h = v.toString(16);
  if (h.length % 2) h = `0${h}`;
  const raw = Buffer.from(h, 'hex');
  if (!pad || raw.length >= pad) return raw;
  const out = Buffer.alloc(pad, 0);
  raw.copy(out, pad - raw.length);
  return out;
};
const modPow = (b: bigint, e: bigint, m: bigint) => {
  let r = 1n;
  let x = ((b % m) + m) % m;
  let k = e;
  while (k > 0n) {
    if (k & 1n) r = (r * x) % m;
    k >>= 1n;
    x = (x * x) % m;
  }
  return r;
};
const hkdf32 = (secret: Buffer, salt: string, info: string) =>
  Buffer.from(hkdfSync('sha512', secret, Buffer.from(salt, 'ascii'), Buffer.from(info, 'ascii'), 32));
const hapNonce = (label8: string) => {
  const n = Buffer.alloc(12, 0);
  Buffer.from(label8, 'ascii').copy(n, 4, 0, 8);
  return n;
};

async function startPinProtectedAirPlayTv(pin: string) {
  const serverId = 'AA:BB:CC:DD:EE:02';
  const kp = generateKeyPairSync('ed25519');
  const privPem = String(kp.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const pubDer = kp.publicKey.export({ type: 'spki', format: 'der' });
  const serverLtpk = Buffer.from(pubDer.subarray(pubDer.byteLength - 32));
  const trusted = new Map<string, Uint8Array>();

  const audioUdp = createSocket('udp4');
  await new Promise<void>((r) => audioUdp.bind(0, '127.0.0.1', () => r()));
  const audioPort = audioUdp.address().port;
  const controlUdp = createSocket('udp4');
  await new Promise<void>((r) => controlUdp.bind(0, '127.0.0.1', () => r()));
  const controlPort = controlUdp.address().port;
  const eventSrv: TcpServer = createServer((s) => s.on('error', () => undefined));
  await new Promise<void>((r) => eventSrv.listen(0, '127.0.0.1', () => r()));
  const eventPort = (eventSrv.address() as { port: number }).port;

  const rtspSrv: TcpServer = createServer((sock) => {
    let buf: Buffer = Buffer.alloc(0);
    let crypto: HapChaChaSession | undefined;
    let pv: AirPlayHapPairVerifyServer | undefined;
    let salt: Buffer | undefined;
    let B: bigint | undefined;
    let b: bigint | undefined;
    let v: bigint | undefined;
    let K: Buffer | undefined;

    const write = (status: string, headers: Record<string, string>, body: Buffer = Buffer.alloc(0), proto = 'RTSP/1.0') => {
      const raw = Buffer.concat([
        Buffer.from(
          [
            `${proto} ${status}`,
            ...Object.entries(headers).map(([k, val]) => `${k}: ${val}`),
            `Content-Length: ${body.length}`,
            '',
            '',
          ].join('\r\n'),
          'utf8',
        ),
        body,
      ]);
      sock.write(crypto ? crypto.encrypt(raw) : raw);
    };

    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, crypto ? crypto.decrypt(chunk) : chunk]);
      while (true) {
        const sep = buf.indexOf('\r\n\r\n');
        if (sep === -1) break;
        const lines = buf.subarray(0, sep).toString('latin1').split('\r\n');
        const [method, uri] = (lines[0] ?? '').split(' ');
        const hdrs: Record<string, string> = {};
        for (let i = 1; i < lines.length; i++) {
          const c = lines[i]!.indexOf(':');
          if (c > 0) hdrs[lines[i]!.slice(0, c).trim().toLowerCase()] = lines[i]!.slice(c + 1).trim();
        }
        const len = Number.parseInt(hdrs['content-length'] ?? '0', 10) || 0;
        if (buf.length < sep + 4 + len) break;
        const body = Buffer.from(buf.subarray(sep + 4, sep + 4 + len));
        buf = buf.subarray(sep + 4 + len);
        const cseqHdr: Record<string, string> = hdrs.cseq ? { CSeq: hdrs.cseq } : {};

        if (uri === '/pair-pin-start') {
          write('200 OK', {}, Buffer.alloc(0), 'HTTP/1.1');
        } else if (uri === '/pair-setup') {
          const tlv = decodeTlv8(body);
          const st = tlv.get(HAP_TLV.State)?.[0];
          const flags = tlv.get(HAP_TLV.Flags)?.[0] ?? 0;
          if (st === 1) {
            if ((flags & 0x10) !== 0 || hdrs['x-apple-hkp'] === '4') {
              write('470 Connection Authorization Required', {}, Buffer.alloc(0), 'HTTP/1.1');
              continue;
            }
            salt = randomBytes(16);
            const x = toBig(sha512(salt, sha512(Buffer.from(`Pair-Setup:${pin}`, 'utf8'))));
            v = modPow(SRP_G, x, SRP_N);
            const k = toBig(sha512(toBytes(SRP_N, 384), toBytes(SRP_G, 384)));
            b = toBig(randomBytes(32));
            B = (k * v + modPow(SRP_G, b, SRP_N)) % SRP_N;
            write(
              '200 OK',
              { 'Content-Type': 'application/octet-stream' },
              encodeTlv8([
                [HAP_TLV.State, Buffer.from([2])],
                [HAP_TLV.Salt, salt],
                [HAP_TLV.PublicKey, toBytes(B)],
              ]),
              'HTTP/1.1',
            );
          } else if (st === 3 && salt && B !== undefined && b !== undefined && v !== undefined) {
            const clientA = tlv.get(HAP_TLV.PublicKey)!;
            const clientProof = tlv.get(HAP_TLV.Proof)!;
            const A = toBig(clientA);
            const u = toBig(sha512(toBytes(A, 384), toBytes(B, 384)));
            const S = modPow((A * modPow(v, u, SRP_N)) % SRP_N, b, SRP_N);
            K = sha512(toBytes(S));
            const hN = sha512(toBytes(SRP_N, 384));
            const hG = sha512(toBytes(SRP_G));
            const hXor = Buffer.alloc(hN.length);
            for (let i = 0; i < hN.length; i++) hXor[i] = hN[i]! ^ hG[i]!;
            const expectedM1 = sha512(hXor, sha512(Buffer.from('Pair-Setup')), salt, clientA, toBytes(B), K);
            if (!timingSafeEqual(expectedM1, clientProof)) {
              write(
                '200 OK',
                { 'Content-Type': 'application/octet-stream' },
                encodeTlv8([
                  [HAP_TLV.State, Buffer.from([4])],
                  [HAP_TLV.Error, Buffer.from([HAP_PAIR_ERROR.Authentication])],
                ]),
                'HTTP/1.1',
              );
              continue;
            }
            write(
              '200 OK',
              { 'Content-Type': 'application/octet-stream' },
              encodeTlv8([
                [HAP_TLV.State, Buffer.from([4])],
                [HAP_TLV.Proof, sha512(clientA, clientProof, K)],
              ]),
              'HTTP/1.1',
            );
          } else if (st === 5 && K) {
            const enc = tlv.get(HAP_TLV.EncryptedData)!;
            const encKey = hkdf32(K, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info');
            const dec = createDecipheriv('chacha20-poly1305', encKey, hapNonce('PS-Msg05'), { authTagLength: 16 });
            dec.setAuthTag(enc.subarray(enc.length - 16));
            const sub = decodeTlv8(Buffer.concat([dec.update(enc.subarray(0, enc.length - 16)), dec.final()]));
            const cId = sub.get(HAP_TLV.Identifier)!;
            const cLtpk = sub.get(HAP_TLV.PublicKey)!;
            const cSig = sub.get(HAP_TLV.Signature)!;
            const cX = hkdf32(K, 'Pair-Setup-Controller-Sign-Salt', 'Pair-Setup-Controller-Sign-Info');
            const cPub = createPublicKey({ key: Buffer.concat([ED25519_SPKI, cLtpk]), format: 'der', type: 'spki' });
            expect(verify(null, Buffer.concat([cX, cId, cLtpk]), cPub, cSig)).toBe(true);
            trusted.set(cId.toString('utf8'), cLtpk);

            const aX = hkdf32(K, 'Pair-Setup-Accessory-Sign-Salt', 'Pair-Setup-Accessory-Sign-Info');
            const aId = Buffer.from(serverId, 'utf8');
            const aSig = sign(null, Buffer.concat([aX, aId, serverLtpk]), kp.privateKey);
            const subM6 = encodeTlv8([
              [HAP_TLV.Identifier, aId],
              [HAP_TLV.PublicKey, serverLtpk],
              [HAP_TLV.Signature, aSig],
            ]);
            const cip = createCipheriv('chacha20-poly1305', encKey, hapNonce('PS-Msg06'), { authTagLength: 16 });
            const sealed = Buffer.concat([cip.update(subM6), cip.final(), cip.getAuthTag()]);
            write(
              '200 OK',
              { 'Content-Type': 'application/octet-stream' },
              encodeTlv8([
                [HAP_TLV.State, Buffer.from([6])],
                [HAP_TLV.EncryptedData, sealed],
              ]),
              'HTTP/1.1',
            );
          }
        } else if (uri === '/pair-verify') {
          pv ??= new AirPlayHapPairVerifyServer(serverId, privPem, trusted);
          const out = pv.handleMessage(body);
          write('200 OK', { 'Content-Type': 'application/octet-stream' }, out.replyTlv, 'HTTP/1.1');
          if (out.establishedKeys) {
            crypto = new HapChaChaSession(out.establishedKeys.controlWriteKey, out.establishedKeys.controlReadKey);
          }
        } else if (method === 'SETUP') {
          const reqDict = decodeBplist(body) as Record<string, unknown>;
          const resp = Array.isArray(reqDict.streams)
            ? encodeBplist({ streams: [{ dataPort: audioPort, controlPort, type: 0x60 }] })
            : encodeBplist({ eventPort, timingPort: controlPort });
          write('200 OK', { ...cseqHdr, 'Content-Type': 'application/x-apple-binary-plist' }, resp);
        } else if (method === 'OPTIONS' || method === 'ANNOUNCE' || method === 'DESCRIBE') {
          // Reject legacy unencrypted RAOP so AirPlay 2 HAP pairing is required
          write('470 Connection Authorization Required', cseqHdr);
        } else {
          write('200 OK', cseqHdr);
        }
      }
    });
  });

  await new Promise<void>((r) => rtspSrv.listen(0, '127.0.0.1', () => r()));
  const port = (rtspSrv.address() as { port: number }).port;
  return {
    port,
    async close() {
      await Promise.all([
        new Promise<void>((r) => rtspSrv.close(() => r())),
        new Promise<void>((r) => eventSrv.close(() => r())),
        new Promise<void>((r) => audioUdp.close(() => r())),
        new Promise<void>((r) => controlUdp.close(() => r())),
      ]);
    },
  };
}

describe('Hub AirPlay 2 Interactive PIN Pairing REST Flow', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.().catch(() => undefined);
  });

  it('pairs a PIN-protected Apple TV via /api/media/airplay/pair/* without leaking keys and persists Pair-Verify for routes', async () => {
    const tv = await startPinProtectedAirPlayTv('7314');
    cleanups.push(() => tv.close());

    const harness = await createMediaHttpHarness();
    cleanups.push(() => harness.close());

    const media = harness.app.get(HubMediaService);
    const now = Date.now();
    media.ingestDiscoveryObservation({
      observationId: 'obs-apple-tv',
      observerKind: 'hub',
      observerId: 'hub-local',
      networkId: 'lan',
      protocol: 'airplay2',
      endpointStableId: 'appletv-living:ap2',
      displayName: 'Living Room Apple TV',
      manufacturer: 'Apple',
      model: 'AppleTV14,1',
      host: '127.0.0.1',
      addresses: ['127.0.0.1'],
      port: tv.port,
      observedAt: now,
      ttlMs: 300_000,
      expiresAt: now + 300_000,
      reachable: true,
    });
    const atv = media.listReconciledDevices().find((d) => d.name === 'Living Room Apple TV')!;
    expect(atv).toBeDefined();

    // 1. Start interactive PIN pairing on Hub -> Apple TV displays PIN
    const started = (await harness.request('POST', '/api/media/airplay/pair/start', {
      deviceId: atv.id,
    })) as { sessionId: string; deviceId: string; deviceName: string; host: string; port: number };
    expect(started.sessionId).toBeTruthy();
    expect(started.deviceId).toBe(atv.id);
    expect(started.deviceName).toBe('Living Room Apple TV');
    expect(JSON.stringify(started)).not.toContain('PRIVATE KEY');

    // 2. Wrong PIN fails with 400 airplay_pairing_invalid_pin
    const wrongRes = await fetch(`${harness.baseUrl}/api/media/airplay/pair/confirm`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${harness.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: started.sessionId, pin: '0000' }),
    });
    expect(wrongRes.status).toBe(400);
    expect(await wrongRes.text()).toContain('airplay_pairing_invalid_pin');

    // 3. Re-start and confirm with real 4-digit PIN -> succeeds & never leaks secrets
    const restarted = (await harness.request('POST', '/api/media/airplay/pair/start', {
      deviceId: atv.id,
    })) as { sessionId: string };
    const confirmed = (await harness.request('POST', '/api/media/airplay/pair/confirm', {
      sessionId: restarted.sessionId,
      pin: '7314',
    })) as { paired: boolean; deviceId: string };
    expect(confirmed.paired).toBe(true);
    expect(confirmed.deviceId).toBe(atv.id);
    expect(JSON.stringify(confirmed)).not.toContain('PRIVATE KEY');

    // 4. Hub now has persisted credentials for Pair-Verify
    const stored = media.airplayPairing.findCredentials(atv.id, '127.0.0.1', tv.port);
    expect(stored?.serverId).toBe('AA:BB:CC:DD:EE:02');
    expect(stored?.serverPublicKeyHex).toHaveLength(64);
  });
});
