/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from 'node:crypto';
import { connect, type Socket as TcpSocket } from 'node:net';
import type { MediaNetworkTrustPolicy } from '@haus/core/media';
import {
  AirPlayHapPairVerifyClient,
  decodeTlv8,
  encodeTlv8,
  HAP_PAIR_ERROR,
  HAP_TLV,
} from '../airplay-pairing.js';
import { computeHapSrpClientStep, deriveHapSessionKey, HapChaChaSession } from '../hap-srp.js';
import { assertSafeMediaHostPort, resolveAndValidateMediaHost } from '../network-guard.js';

const ED25519_VERIFY_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface AirPlayHapPairingCredentials {
  readonly clientId: string;
  readonly clientPrivateKeyPem: string;
  readonly serverId: string;
  readonly serverPublicKeyHex: string;
  readonly host: string;
  readonly port: number;
  readonly pairedAt: number;
}

interface HttpTlvResponse {
  readonly status: number;
  readonly bodyBytes: Buffer;
}

function hapNonce(label8: string): Buffer {
  const nonce = Buffer.alloc(12, 0);
  Buffer.from(label8, 'ascii').copy(nonce, 4, 0, 8);
  return nonce;
}

function deriveHapKey32(sharedSecret: Uint8Array, salt: string, info: string): Buffer {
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

function chachaSeal(key32: Buffer, nonce12: Buffer, plaintext: Buffer): Buffer {
  const cipher = createCipheriv('chacha20-poly1305', key32, nonce12, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([ct, cipher.getAuthTag()]);
}

function chachaOpen(key32: Buffer, nonce12: Buffer, sealed: Buffer): Buffer {
  if (sealed.byteLength < 16) throw new Error('airplay2_pair_m6_truncated');
  const ct = sealed.subarray(0, sealed.byteLength - 16);
  const tag = sealed.subarray(sealed.byteLength - 16);
  const decipher = createDecipheriv('chacha20-poly1305', key32, nonce12, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function rawEd25519PublicKey(pub: KeyObject): Buffer {
  const der = pub.export({ type: 'spki', format: 'der' });
  return Buffer.from(der.subarray(der.byteLength - 32));
}

function importRawEd25519PublicKey(raw32: Uint8Array): KeyObject {
  if (raw32.byteLength !== 32) throw new Error('airplay2_pair_invalid_ed25519_key');
  return createPublicKey({
    key: Buffer.concat([ED25519_VERIFY_SPKI_PREFIX, Buffer.from(raw32)]),
    format: 'der',
    type: 'spki',
  });
}

/**
 * Interactive AirPlay 2 / Apple TV HomeKit HAP Pair-Setup session (`X-Apple-HKP: 3`):
 * 1. `start()` opens a persistent keep-alive TCP socket, triggers `POST /pair-pin-start`
 *    with `X-Apple-Client-Name: Haus` so Apple TV displays the 4-digit PIN on screen,
 *    and executes Pair-Setup M1 -> M2 while holding the socket open for the user's PIN.
 * 2. `finish(pin)` completes SRP-6a M3 -> M4 and Ed25519 identity exchange M5 -> M6,
 *    returning persistent `AirPlayHapPairingCredentials` for all future Pair-Verify sessions.
 */
export class AirPlay2InteractivePairingSession {
  private tcp?: TcpSocket;
  private rxBuf: Buffer = Buffer.alloc(0);
  private rxWaiter?: () => void;
  private m2Salt?: Buffer;
  private m2ServerPub?: Buffer;
  private closed = false;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly clientName = 'Haus',
    private readonly trustPolicy: MediaNetworkTrustPolicy = {
      allowPrivateLan: true,
      allowLoopback: true,
    },
  ) {
    assertSafeMediaHostPort(host, port, trustPolicy, 'tcp:');
  }

  private parseNextResponse(): HttpTlvResponse | undefined {
    const sep = Buffer.from('\r\n\r\n', 'ascii');
    const headEnd = this.rxBuf.indexOf(sep);
    if (headEnd === -1) return undefined;
    const lines = this.rxBuf.subarray(0, headEnd).toString('latin1').split('\r\n');
    const status = Number.parseInt((lines[0] ?? '').split(' ')[1] ?? '500', 10);
    let contentLen = 0;
    for (let i = 1; i < lines.length; i++) {
      const idx = lines[i]!.indexOf(':');
      if (idx > 0 && lines[i]!.slice(0, idx).trim().toLowerCase() === 'content-length') {
        contentLen = Number.parseInt(lines[i]!.slice(idx + 1).trim(), 10) || 0;
      }
    }
    const totalLen = headEnd + 4 + contentLen;
    if (this.rxBuf.byteLength < totalLen) return undefined;
    const bodyBytes = Buffer.from(this.rxBuf.subarray(headEnd + 4, totalLen));
    this.rxBuf = this.rxBuf.subarray(totalLen);
    return { status, bodyBytes };
  }

  private async postHttp(uri: string, body: Buffer = Buffer.alloc(0)): Promise<HttpTlvResponse> {
    const sock = this.tcp;
    if (!sock || sock.destroyed || this.closed) {
      throw new Error('airplay_pairing_session_closed');
    }
    const headers: Record<string, string> = {
      'User-Agent': 'AirPlay/320.20',
      Connection: 'keep-alive',
      'X-Apple-HKP': '3',
      'X-Apple-Client-Name': this.clientName,
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(body.byteLength),
    };
    const head = [
      `POST ${uri} HTTP/1.1`,
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      '',
      '',
    ].join('\r\n');
    sock.write(Buffer.concat([Buffer.from(head, 'utf8'), body]));

    return new Promise<HttpTlvResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        sock.off('close', onClose);
        this.rxWaiter = undefined;
        reject(new Error(`airplay_pairing_timeout_${uri}`));
      }, 12_000);
      timer.unref();
      const onClose = () => {
        clearTimeout(timer);
        this.rxWaiter = undefined;
        reject(new Error('airplay_pairing_socket_closed'));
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
  }

  /**
   * Opens TCP connection, triggers on-screen 4-digit PIN on Apple TV (`/pair-pin-start`),
   * and executes HAP Pair-Setup M1 -> M2 while keeping the TCP session alive for `finish(pin)`.
   */
  async start(): Promise<void> {
    await resolveAndValidateMediaHost(this.host, this.port, this.trustPolicy, 'tcp:');
    const sock = await new Promise<TcpSocket>((resolve, reject) => {
      const s = connect({ host: this.host, port: this.port }, () => {
        s.setNoDelay(true);
        s.setKeepAlive(true, 15_000);
        resolve(s);
      });
      s.once('error', reject);
    });
    this.tcp = sock;
    sock.on('error', () => undefined);
    sock.on('data', (chunk: Buffer) => {
      this.rxBuf = this.rxBuf.byteLength === 0 ? chunk : Buffer.concat([this.rxBuf, chunk]);
      this.rxWaiter?.();
    });

    // Trigger on-screen 4-digit PIN display on Apple TV / AirPlay 2 receiver
    await this.postHttp('/pair-pin-start', Buffer.alloc(0)).catch(() => undefined);

    // M1: standard persistent HAP Pair-Setup (no transient flag)
    let m2Resp = await this.postHttp(
      '/pair-setup',
      encodeTlv8([
        [HAP_TLV.Method, Buffer.from([0x00])],
        [HAP_TLV.State, Buffer.from([0x01])],
      ]),
    );
    if (m2Resp.status !== 200) {
      // Fallback to Method 0x01 (Pair-Setup with Auth) for strict HomeKit targets
      m2Resp = await this.postHttp(
        '/pair-setup',
        encodeTlv8([
          [HAP_TLV.Method, Buffer.from([0x01])],
          [HAP_TLV.State, Buffer.from([0x01])],
        ]),
      );
    }
    if (m2Resp.status !== 200) {
      await this.cancel();
      throw new Error(`airplay_pairing_start_http_${m2Resp.status}`);
    }
    const m2 = decodeTlv8(m2Resp.bodyBytes);
    const errCode = m2.get(HAP_TLV.Error)?.[0];
    if (errCode) {
      await this.cancel();
      if (errCode === HAP_PAIR_ERROR.Busy) throw new Error('airplay_pairing_busy');
      if (errCode === HAP_PAIR_ERROR.MaxTries) throw new Error('airplay_pairing_max_tries');
      throw new Error(`airplay_pairing_m2_error_${errCode}`);
    }
    const salt = m2.get(HAP_TLV.Salt);
    const serverPub = m2.get(HAP_TLV.PublicKey);
    if (!salt || !serverPub) {
      await this.cancel();
      throw new Error('airplay_pairing_m2_missing_fields');
    }
    this.m2Salt = salt;
    this.m2ServerPub = serverPub;
  }

  /**
   * Completes Pair-Setup M3 -> M4 -> M5 -> M6 with the 4-digit PIN displayed on the Apple TV.
   */
  async finish(rawPin: string): Promise<AirPlayHapPairingCredentials> {
    const pin = rawPin.trim();
    if (!pin || pin.length > 32) {
      throw new Error('airplay_pairing_invalid_pin');
    }
    if (!this.m2Salt || !this.m2ServerPub || !this.tcp || this.tcp.destroyed) {
      throw new Error('airplay_pairing_session_expired');
    }

    const srp = computeHapSrpClientStep({
      username: 'Pair-Setup',
      password: pin,
      salt: this.m2Salt,
      serverPublicKey: this.m2ServerPub,
    });

    const m3 = encodeTlv8([
      [HAP_TLV.State, Buffer.from([0x03])],
      [HAP_TLV.PublicKey, srp.clientPublicKey],
      [HAP_TLV.Proof, srp.clientProof],
    ]);
    const m4Resp = await this.postHttp('/pair-setup', m3);
    if (m4Resp.status !== 200) {
      await this.cancel();
      throw new Error(`airplay_pairing_m4_http_${m4Resp.status}`);
    }
    const m4 = decodeTlv8(m4Resp.bodyBytes);
    const m4Err = m4.get(HAP_TLV.Error)?.[0];
    if (m4Err) {
      await this.cancel();
      if (m4Err === HAP_PAIR_ERROR.Authentication) {
        throw new Error('airplay_pairing_invalid_pin');
      }
      if (m4Err === HAP_PAIR_ERROR.MaxTries) {
        throw new Error('airplay_pairing_max_tries');
      }
      throw new Error(`airplay_pairing_m4_error_${m4Err}`);
    }
    const serverProof = m4.get(HAP_TLV.Proof);
    if (
      !serverProof ||
      serverProof.byteLength !== srp.expectedServerProof.byteLength ||
      !timingSafeEqual(serverProof, srp.expectedServerProof)
    ) {
      await this.cancel();
      throw new Error('airplay_pairing_invalid_pin');
    }

    // M5: Exchange long-term Ed25519 identity keys
    const clientId = randomUUID().toUpperCase();
    const clientIdBuf = Buffer.from(clientId, 'utf8');
    const kp = generateKeyPairSync('ed25519');
    const clientLtpk = rawEd25519PublicKey(kp.publicKey);
    const clientPrivateKeyPem = String(kp.privateKey.export({ type: 'pkcs8', format: 'pem' }));

    const iOSDeviceX = deriveHapKey32(
      srp.sessionKey,
      'Pair-Setup-Controller-Sign-Salt',
      'Pair-Setup-Controller-Sign-Info',
    );
    const iOSDeviceInfo = Buffer.concat([iOSDeviceX, clientIdBuf, clientLtpk]);
    const clientSig = sign(null, iOSDeviceInfo, kp.privateKey);
    const subM5 = encodeTlv8([
      [HAP_TLV.Identifier, clientIdBuf],
      [HAP_TLV.PublicKey, clientLtpk],
      [HAP_TLV.Signature, clientSig],
    ]);
    const encKey = deriveHapKey32(
      srp.sessionKey,
      'Pair-Setup-Encrypt-Salt',
      'Pair-Setup-Encrypt-Info',
    );
    const sealedM5 = chachaSeal(encKey, hapNonce('PS-Msg05'), subM5);

    const m5 = encodeTlv8([
      [HAP_TLV.State, Buffer.from([0x05])],
      [HAP_TLV.EncryptedData, sealedM5],
    ]);
    const m6Resp = await this.postHttp('/pair-setup', m5);
    if (m6Resp.status !== 200) {
      await this.cancel();
      throw new Error(`airplay_pairing_m6_http_${m6Resp.status}`);
    }
    const m6 = decodeTlv8(m6Resp.bodyBytes);
    const m6Err = m6.get(HAP_TLV.Error)?.[0];
    if (m6Err) {
      await this.cancel();
      throw new Error(`airplay_pairing_m6_error_${m6Err}`);
    }
    const encM6 = m6.get(HAP_TLV.EncryptedData);
    if (!encM6) {
      await this.cancel();
      throw new Error('airplay_pairing_m6_missing_encrypted_data');
    }
    const plainM6 = chachaOpen(encKey, hapNonce('PS-Msg06'), encM6);
    const subM6 = decodeTlv8(plainM6);
    const accIdBuf = subM6.get(HAP_TLV.Identifier);
    const accLtpk = subM6.get(HAP_TLV.PublicKey);
    const accSig = subM6.get(HAP_TLV.Signature);
    if (!accIdBuf || !accLtpk || !accSig) {
      await this.cancel();
      throw new Error('airplay_pairing_m6_malformed');
    }
    const accessoryX = deriveHapKey32(
      srp.sessionKey,
      'Pair-Setup-Accessory-Sign-Salt',
      'Pair-Setup-Accessory-Sign-Info',
    );
    const accessoryInfo = Buffer.concat([accessoryX, accIdBuf, accLtpk]);
    const valid = verify(null, accessoryInfo, importRawEd25519PublicKey(accLtpk), accSig);
    if (!valid) {
      await this.cancel();
      throw new Error('airplay_pairing_server_signature_invalid');
    }

    await this.cancel();
    return {
      clientId,
      clientPrivateKeyPem,
      serverId: accIdBuf.toString('utf8'),
      serverPublicKeyHex: accLtpk.toString('hex'),
      host: this.host,
      port: this.port,
      pairedAt: Date.now(),
    };
  }

  async cancel(): Promise<void> {
    this.closed = true;
    const sock = this.tcp;
    this.tcp = undefined;
    this.m2Salt = undefined;
    this.m2ServerPub = undefined;
    if (sock && !sock.destroyed) sock.destroy();
  }
}

export async function performAirPlay2HapAuth(input: {
  readonly host: string;
  readonly port: number;
  readonly pairingCredentials?: AirPlayHapPairingCredentials;
  readonly postHttp: (
    uri: string,
    headers: Record<string, string>,
    body: Buffer,
  ) => Promise<{ readonly status: number; readonly bodyBytes: Buffer }>;
}): Promise<{ readonly sharedSecret: Buffer; readonly controlCrypto: HapChaChaSession }> {
  if (input.pairingCredentials) {
    const creds = input.pairingCredentials;
    const pv = new AirPlayHapPairVerifyClient(
      creds.clientId,
      creds.clientPrivateKeyPem,
      creds.serverPublicKeyHex,
    );
    const m2Resp = await input.postHttp(
      '/pair-verify',
      { 'Content-Type': 'application/octet-stream', 'X-Apple-HKP': '3' },
      pv.buildM1(),
    );
    if (m2Resp.status === 470 || m2Resp.status === 403) {
      throw new Error(`airplay_pairing_required:${input.host}:${input.port}`);
    }
    if (m2Resp.status !== 200) throw new Error(`airplay2_verify_m2_http_${m2Resp.status}`);
    const { m3Tlv, serverId } = pv.processM2AndBuildM3(m2Resp.bodyBytes);
    const m4Resp = await input.postHttp(
      '/pair-verify',
      { 'Content-Type': 'application/octet-stream', 'X-Apple-HKP': '3' },
      m3Tlv,
    );
    if (m4Resp.status === 470 || m4Resp.status === 403) {
      throw new Error(`airplay_pairing_required:${input.host}:${input.port}`);
    }
    if (m4Resp.status !== 200) throw new Error(`airplay2_verify_m4_http_${m4Resp.status}`);
    const keys = pv.finishM4(m4Resp.bodyBytes, serverId);
    if (!keys.sharedSecret) throw new Error('airplay2_verify_missing_secret');
    return {
      sharedSecret: keys.sharedSecret,
      controlCrypto: new HapChaChaSession(keys.controlWriteKey, keys.controlReadKey),
    };
  }

  const m1 = encodeTlv8([
    [HAP_TLV.Method, Buffer.from([0x00])],
    [HAP_TLV.State, Buffer.from([0x01])],
    [HAP_TLV.Flags, Buffer.from([0x10])],
  ]);
  const m2Resp = await input.postHttp(
    '/pair-setup',
    { 'Content-Type': 'application/octet-stream', 'X-Apple-HKP': '4' },
    m1,
  );
  if (m2Resp.status === 470 || m2Resp.status === 403) {
    throw new Error(`airplay_pairing_required:${input.host}:${input.port}`);
  }
  if (m2Resp.status !== 200) throw new Error(`airplay2_pair_m2_http_${m2Resp.status}`);
  const m2 = decodeTlv8(m2Resp.bodyBytes);
  if (m2.get(HAP_TLV.Error)) {
    throw new Error(`airplay_pairing_required:${input.host}:${input.port}`);
  }
  const salt = m2.get(HAP_TLV.Salt);
  const serverPub = m2.get(HAP_TLV.PublicKey);
  if (!salt || !serverPub) throw new Error('airplay2_pair_m2_missing_fields');

  const srp = computeHapSrpClientStep({
    username: 'Pair-Setup',
    password: '3939',
    salt,
    serverPublicKey: serverPub,
  });
  const m3 = encodeTlv8([
    [HAP_TLV.State, Buffer.from([0x03])],
    [HAP_TLV.PublicKey, srp.clientPublicKey],
    [HAP_TLV.Proof, srp.clientProof],
  ]);
  const m4Resp = await input.postHttp(
    '/pair-setup',
    { 'Content-Type': 'application/octet-stream', 'X-Apple-HKP': '4' },
    m3,
  );
  if (m4Resp.status === 470 || m4Resp.status === 403) {
    throw new Error(`airplay_pairing_required:${input.host}:${input.port}`);
  }
  if (m4Resp.status !== 200) throw new Error(`airplay2_pair_m4_http_${m4Resp.status}`);
  const m4 = decodeTlv8(m4Resp.bodyBytes);
  if (m4.get(HAP_TLV.Error)) {
    throw new Error(`airplay_pairing_required:${input.host}:${input.port}`);
  }

  return {
    sharedSecret: srp.sessionKey,
    controlCrypto: new HapChaChaSession(
      deriveHapSessionKey(srp.sessionKey, 'Control-Salt', 'Control-Write-Encryption-Key'),
      deriveHapSessionKey(srp.sessionKey, 'Control-Salt', 'Control-Read-Encryption-Key'),
    ),
  };
}
