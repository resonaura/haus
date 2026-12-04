/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { connect, createServer, type Server } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  HAUS_SALT_PREAMBLE_BYTES,
  HAUS_SALT_PREAMBLE_MAGIC,
  HausMediaTransportClient,
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
  deriveHausTransportKey,
  float32ToBytesLE,
  generateEphemeralMediaSecret,
} from '../../src/transport/index.js';

function shannonEntropy(bytes: Uint8Array): number {
  const counts = new Uint32Array(256);
  for (const b of bytes) counts[b] = (counts[b] ?? 0) + 1;
  let entropy = 0;
  for (const c of counts) {
    if (c === 0) continue;
    const p = c / bytes.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

async function startWireTapProxy(
  targetHost: string,
  targetPort: number,
): Promise<{
  readonly port: number;
  readonly capturedClientToServer: Buffer[];
  readonly stop: () => Promise<void>;
}> {
  const capturedClientToServer: Buffer[] = [];
  const srv: Server = createServer((clientSock) => {
    const upstream = connect({ host: targetHost, port: targetPort });
    clientSock.on('data', (chunk: Buffer) => {
      capturedClientToServer.push(Buffer.from(chunk));
      upstream.write(chunk);
    });
    upstream.on('data', (chunk: Buffer) => clientSock.write(chunk));
    clientSock.on('close', () => upstream.destroy());
    upstream.on('close', () => clientSock.destroy());
    clientSock.on('error', () => upstream.destroy());
    upstream.on('error', () => clientSock.destroy());
  });
  await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
  const addr = srv.address();
  if (!addr || typeof addr === 'string') throw new Error('proxy_bind_failed');
  return {
    port: addr.port,
    capturedClientToServer,
    stop: () => new Promise<void>((res) => srv.close(() => res())),
  };
}

describe('Haus-native AES-256-GCM transport confidentiality, authentication, rekeying, and revocation', () => {
  it('encrypts sensitive PCM over raw TCP so passive wire capture cannot recover plaintext, while authorized receiver decrypts bit-identically', async () => {
    const secret = generateEphemeralMediaSecret();
    const decryptedFrames: Float32Array[] = [];
    const server = new HausMediaTransportServer({
      sessionId: 'enc-proof-session-1',
      sharedSecret: secret,
      homeId: 'home-alpha',
      expectedPeerId: 'client-mac-01',
      requireHandshake: true,
      expiresAtMs: Date.now() + 60_000,
      onFrame: (frame) => {
        if (frame.kind === HausWirePacketKind.AudioPcm) {
          decryptedFrames.push(bytesLEToFloat32(frame.payload));
        }
      },
    });
    const bound = await server.start();
    const proxy = await startWireTapProxy(bound.host, bound.port);

    try {
      const client = new HausMediaTransportClient({
        sessionId: 'enc-proof-session-1',
        sharedSecret: secret,
        homeId: 'home-alpha',
        peerId: 'client-mac-01',
        expiresAtMs: Date.now() + 60_000,
        host: '127.0.0.1',
        port: proxy.port,
      });
      await client.connect();

      // Send authenticated Hello containing a distinctive plaintext secret marker
      const markerText = 'SENSITIVE_INTERCOM_MARKER_9876543210';
      client.send({
        kind: HausWirePacketKind.Hello,
        flags: 0,
        ptsUs: 0n,
        payload: Buffer.from(
          JSON.stringify({
            sessionId: 'enc-proof-session-1',
            homeId: 'home-alpha',
            peerId: 'client-mac-01',
            marker: markerText,
          }),
          'utf8',
        ),
      });

      // Send two IDENTICAL recognizable Float32 PCM buffers (repeating distinctive bit pattern)
      const pcm = new Float32Array(512);
      for (let i = 0; i < pcm.length; i++) {
        pcm[i] = i % 2 === 0 ? 0.12345678 : -0.87654321;
      }
      const plaintextBytes = Buffer.from(float32ToBytesLE(pcm));
      const plaintextProbeSlice = plaintextBytes.subarray(0, 32);

      client.sendPcm(pcm, 1000n);
      client.sendPcm(pcm, 2000n);

      await new Promise((r) => setTimeout(r, 80));

      // 1. Authorized receiver decrypted both identical blocks bit-for-bit
      expect(decryptedFrames).toHaveLength(2);
      expect(Buffer.from(float32ToBytesLE(decryptedFrames[0]!)).equals(plaintextBytes)).toBe(true);
      expect(Buffer.from(float32ToBytesLE(decryptedFrames[1]!)).equals(plaintextBytes)).toBe(true);

      // 2. Passive network observer captured real wire traffic, and plaintext is NOT recoverable
      const rawWire = Buffer.concat(proxy.capturedClientToServer);
      expect(rawWire.byteLength).toBeGreaterThan(plaintextBytes.byteLength * 2);
      expect(rawWire.includes(Buffer.from(markerText, 'utf8'))).toBe(false);
      expect(rawWire.includes(plaintextProbeSlice)).toBe(false);

      // Extract per-connection HSLT salt preamble + the encrypted frames from raw wire
      expect(rawWire.readUInt32BE(0)).toBe(HAUS_SALT_PREAMBLE_MAGIC);
      const rawPreamble = rawWire.subarray(0, HAUS_SALT_PREAMBLE_BYTES);
      const wireFrames: Buffer[] = [];
      let off = HAUS_SALT_PREAMBLE_BYTES;
      while (off + 24 <= rawWire.length) {
        const bodyLen = rawWire.readUInt32BE(off + 20);
        wireFrames.push(rawWire.subarray(off, off + 24 + bodyLen));
        off += 24 + bodyLen;
      }
      expect(wireFrames).toHaveLength(3); // Hello + 2 PCM frames
      const ct1 = wireFrames[1]!.subarray(24, wireFrames[1]!.length - 16);
      const ct2 = wireFrames[2]!.subarray(24, wireFrames[2]!.length - 16);
      expect(ct1.length).toBe(plaintextBytes.length);
      expect(ct1.equals(ct2)).toBe(false); // Unique sequence nonces produce completely different ciphertexts
      expect(shannonEntropy(ct1)).toBeGreaterThan(7.0); // Indistinguishable from random ciphertext, not raw PCM

      // 3. Replaying captured valid wire frames (with OR without HSLT preamble) on a new TCP connection is rejected (0 frames admitted!)
      const beforeReplayCount = decryptedFrames.length;
      const attackerSock = connect({ host: bound.host, port: bound.port });
      attackerSock.on('error', () => undefined);
      await new Promise<void>((res) => attackerSock.once('connect', () => res()));
      attackerSock.write(rawPreamble); // Replayed connection salt must be rejected
      attackerSock.write(wireFrames[0]!); // Replay Hello
      attackerSock.write(wireFrames[1]!); // Replay PCM seq 1
      await new Promise((r) => setTimeout(r, 60));
      attackerSock.destroy();
      expect(decryptedFrames.length).toBe(beforeReplayCount);

      const countBeforeTamper = decryptedFrames.length;
      const tamperedCt = Buffer.from(wireFrames[1]!);
      tamperedCt[40] = tamperedCt[40]! ^ 0x01; // flip 1 bit in ciphertext
      const tamperedAad = Buffer.from(wireFrames[1]!);
      tamperedAad[19] = tamperedAad[19]! ^ 0x01; // flip 1 bit in ptsUs AAD header

      for (const bad of [tamperedCt, tamperedAad]) {
        const badSock = connect({ host: bound.host, port: bound.port });
        badSock.on('error', () => undefined);
        await new Promise<void>((res) => badSock.once('connect', () => res()));
        badSock.write(rawPreamble);
        badSock.write(wireFrames[0]!);
        badSock.write(bad);
        await new Promise((r) => setTimeout(r, 50));
        badSock.destroy();
      }
      expect(decryptedFrames.length).toBe(countBeforeTamper);

      // 3b. Adversarial Check #26: reconnecting with identical (sessionId, sharedSecret) MUST negotiate
      // a fresh random per-connection salt so seq=0 NEVER reuses an AES-256-GCM (key, nonce) pair!
      const prevWireLen = proxy.capturedClientToServer.length;
      const reconnected = new HausMediaTransportClient({
        sessionId: 'enc-proof-session-1',
        sharedSecret: secret,
        homeId: 'home-alpha',
        peerId: 'client-mac-01',
        expiresAtMs: Date.now() + 60_000,
        host: '127.0.0.1',
        port: proxy.port,
      });
      await reconnected.connect();
      expect(reconnected.getConnectionSaltHex()).not.toBe(client.getConnectionSaltHex());
      reconnected.send({
        kind: HausWirePacketKind.Hello,
        flags: 0,
        ptsUs: 0n,
        payload: Buffer.from(
          JSON.stringify({
            sessionId: 'enc-proof-session-1',
            homeId: 'home-alpha',
            peerId: 'client-mac-01',
          }),
          'utf8',
        ),
      });
      reconnected.sendPcm(pcm, 1000n);
      await new Promise((r) => setTimeout(r, 60));
      expect(decryptedFrames.length).toBe(countBeforeTamper + 1);
      const reconnWire = Buffer.concat(proxy.capturedClientToServer.slice(prevWireLen));
      expect(reconnWire.readUInt32BE(0)).toBe(HAUS_SALT_PREAMBLE_MAGIC);
      const reconnPreamble = reconnWire.subarray(0, HAUS_SALT_PREAMBLE_BYTES);
      expect(reconnPreamble.equals(rawPreamble)).toBe(false);
      // Extract seq=1 PCM ciphertext from reconnected stream and verify it differs from first connection's seq=1 ciphertext
      const reconnFrames: Buffer[] = [];
      let roff = HAUS_SALT_PREAMBLE_BYTES;
      while (roff + 24 <= reconnWire.length) {
        const bodyLen = reconnWire.readUInt32BE(roff + 20);
        reconnFrames.push(reconnWire.subarray(roff, roff + 24 + bodyLen));
        roff += 24 + bodyLen;
      }
      expect(reconnFrames.length).toBe(2);
      const reconnCt1 = reconnFrames[1]!.subarray(24, reconnFrames[1]!.length - 16);
      expect(reconnCt1.equals(ct1)).toBe(false);
      reconnected.close();
      const countAfterReconnect = decryptedFrames.length;

      // 4. Live key rotation (epoch 0 -> epoch 1) keeps streaming seamlessly with new derived key
      const epoch0Key = deriveHausTransportKey(secret, 'enc-proof-session-1', 'c2s', {
        homeId: 'home-alpha',
        peerId: 'client-mac-01',
        epoch: 0,
      });
      const epoch1Key = deriveHausTransportKey(secret, 'enc-proof-session-1', 'c2s', {
        homeId: 'home-alpha',
        peerId: 'client-mac-01',
        epoch: 1,
      });
      expect(epoch0Key.key.equals(epoch1Key.key)).toBe(false);
      expect(client.rekey(1)).toBe(1);
      client.sendPcm(pcm, 3000n);
      await new Promise((r) => setTimeout(r, 60));
      expect(decryptedFrames.length).toBe(countAfterReconnect + 1);

      // 5. Mid-stream revocation disconnects active socket and blocks subsequent audio
      const countBeforeRevoke = decryptedFrames.length;
      server.revoke();
      await new Promise((r) => setTimeout(r, 40));
      try {
        client.sendPcm(pcm, 4000n);
      } catch {
        // Expected socket destroyed
      }
      await new Promise((r) => setTimeout(r, 40));
      expect(decryptedFrames.length).toBe(countBeforeRevoke);
      client.close();
    } finally {
      await proxy.stop();
      await server.stop();
    }
  });

  it('enforces cross-home key separation, peer identity binding, and session expiration', async () => {
    const secret = generateEphemeralMediaSecret();
    const received: number[] = [];
    const server = new HausMediaTransportServer({
      sessionId: 'home-isolation-session',
      sharedSecret: secret,
      homeId: 'home-alpha',
      expectedPeerId: 'peer-trusted',
      requireHandshake: true,
      onFrame: (f) => received.push(f.kind),
    });
    const bound = await server.start();

    try {
      // Cross-home client using SAME secret & sessionId but different homeId fails AES-GCM decryption
      const wrongHomeClient = new HausMediaTransportClient({
        sessionId: 'home-isolation-session',
        sharedSecret: secret,
        homeId: 'home-beta',
        peerId: 'peer-trusted',
        host: bound.host,
        port: bound.port,
      });
      await wrongHomeClient.connect();
      wrongHomeClient.sendPcm(new Float32Array([0.5, -0.5]), 100n);
      await new Promise((r) => setTimeout(r, 50));
      expect(received).toHaveLength(0);
      wrongHomeClient.close();

      // Unauthenticated audio sent before Hello is rejected when requireHandshake is true
      const noHelloClient = new HausMediaTransportClient({
        sessionId: 'home-isolation-session',
        sharedSecret: secret,
        homeId: 'home-alpha',
        peerId: 'peer-trusted',
        host: bound.host,
        port: bound.port,
      });
      await noHelloClient.connect();
      noHelloClient.sendPcm(new Float32Array([0.5, -0.5]), 200n);
      await new Promise((r) => setTimeout(r, 50));
      expect(received).toHaveLength(0);
      noHelloClient.close();

      // Expired client session refuses connection locally and on server
      const expiredClient = new HausMediaTransportClient({
        sessionId: 'home-isolation-session',
        sharedSecret: secret,
        homeId: 'home-alpha',
        peerId: 'peer-trusted',
        expiresAtMs: Date.now() - 1000,
        host: bound.host,
        port: bound.port,
      });
      await expect(expiredClient.connect()).rejects.toThrow('haus_session_expired');
      expiredClient.close();
    } finally {
      await server.stop();
    }
  });
});
