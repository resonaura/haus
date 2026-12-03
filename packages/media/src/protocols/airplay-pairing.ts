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
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import type { AirPlayReceiverCategory } from '@haus/core/media';

// Apple HomeKit Accessory Protocol (HAP) TLV8 tags for AirPlay 2 ordinary session security
export const HAP_TLV = {
  Method: 0x00,
  Identifier: 0x01,
  Salt: 0x02,
  PublicKey: 0x03,
  Proof: 0x04,
  EncryptedData: 0x05,
  State: 0x06,
  Error: 0x07,
  Signature: 0x0a,
  Flags: 0x13,
} as const;

export const HAP_PAIR_ERROR = {
  Authentication: 0x02,
  MaxTries: 0x04,
  Busy: 0x07,
} as const;

export function encodeTlv8(entries: ReadonlyArray<readonly [number, Uint8Array]>): Buffer {
  const chunks: Buffer[] = [];
  for (const [tag, value] of entries) {
    let offset = 0;
    if (value.byteLength === 0) {
      chunks.push(Buffer.from([tag & 0xff, 0]));
      continue;
    }
    while (offset < value.byteLength) {
      const len = Math.min(255, value.byteLength - offset);
      const hdr = Buffer.from([tag & 0xff, len]);
      chunks.push(hdr, Buffer.from(value.subarray(offset, offset + len)));
      offset += len;
    }
  }
  return Buffer.concat(chunks);
}

export function decodeTlv8(bytes: Uint8Array): Map<number, Buffer> {
  const map = new Map<number, Buffer>();
  let pos = 0;
  while (pos + 2 <= bytes.byteLength) {
    const tag = bytes[pos++]!;
    const len = bytes[pos++]!;
    if (pos + len > bytes.byteLength) throw new Error('truncated_hap_tlv8');
    const slice = Buffer.from(bytes.subarray(pos, pos + len));
    pos += len;
    const prev = map.get(tag);
    map.set(tag, prev ? Buffer.concat([prev, slice]) : slice);
  }
  return map;
}

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function rawX25519PublicKey(pub: KeyObject): Buffer {
  const der = pub.export({ type: 'spki', format: 'der' });
  return Buffer.from(der.subarray(der.byteLength - 32));
}

function importRawX25519PublicKey(raw32: Uint8Array): KeyObject {
  if (raw32.byteLength !== 32) throw new Error('invalid_x25519_public_key');
  return createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(raw32)]),
    format: 'der',
    type: 'spki',
  });
}

function importRawEd25519PublicKey(raw32: Uint8Array): KeyObject {
  if (raw32.byteLength !== 32) throw new Error('invalid_ed25519_public_key');
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw32)]),
    format: 'der',
    type: 'spki',
  });
}

function rawEd25519PublicKey(pub: KeyObject): Buffer {
  const der = pub.export({ type: 'spki', format: 'der' });
  return Buffer.from(der.subarray(der.byteLength - 32));
}

function hapNonce(label8: string): Buffer {
  const nonce = Buffer.alloc(12, 0);
  Buffer.from(label8, 'ascii').copy(nonce, 4, 0, 8);
  return nonce;
}

function chachaSeal(key32: Buffer, nonce12: Buffer, plaintext: Buffer, aad?: Buffer): Buffer {
  const cipher = createCipheriv('chacha20-poly1305', key32, nonce12, { authTagLength: 16 });
  if (aad) cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([ct, cipher.getAuthTag()]);
}

function chachaOpen(key32: Buffer, nonce12: Buffer, sealed: Buffer, aad?: Buffer): Buffer {
  if (sealed.byteLength < 16) throw new Error('truncated_chacha_payload');
  const ct = sealed.subarray(0, sealed.byteLength - 16);
  const tag = sealed.subarray(sealed.byteLength - 16);
  const decipher = createDecipheriv('chacha20-poly1305', key32, nonce12, { authTagLength: 16 });
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

function deriveHapKey(sharedSecret: Buffer, salt: string, info: string): Buffer {
  return Buffer.from(
    hkdfSync('sha512', sharedSecret, Buffer.from(salt, 'ascii'), Buffer.from(info, 'ascii'), 32),
  );
}

export interface AirPlayVerifiedSessionKeys {
  readonly peerId: string;
  readonly controlWriteKey: Buffer;
  readonly controlReadKey: Buffer;
  readonly audioSessionKey: Buffer;
  readonly transientMode: boolean;
}

/**
 * Receiver-side HAP Pair-Verify state machine (M1->M2, M3->M4) for ordinary encrypted AirPlay sessions.
 * Distinct from FairPlay DRM protected content (which remains honestly classified unsupported).
 */
export class AirPlayHapPairVerifyServer {
  private readonly identityPriv: KeyObject;
  private readonly identityPubRaw: Buffer;
  private ephemeralPriv?: KeyObject;
  private ephemeralPubRaw?: Buffer;
  private clientEphemeralPubRaw?: Buffer;
  private sharedSecret?: Buffer;
  private verifyEncryptKey?: Buffer;

  constructor(
    private readonly deviceId: string,
    ed25519PrivateKeyPem: string,
    private readonly trustedClientKeys?: ReadonlyMap<string, Uint8Array>,
  ) {
    this.identityPriv = createPrivateKey(ed25519PrivateKeyPem);
    this.identityPubRaw = rawEd25519PublicKey(createPublicKey(this.identityPriv));
  }

  get publicKeyHex(): string {
    return this.identityPubRaw.toString('hex');
  }

  handleMessage(tlvBytes: Uint8Array): {
    readonly replyTlv: Buffer;
    readonly establishedKeys?: AirPlayVerifiedSessionKeys;
  } {
    const tlv = decodeTlv8(tlvBytes);
    const state = tlv.get(HAP_TLV.State)?.[0];

    if (state === 1) {
      const clientPub = tlv.get(HAP_TLV.PublicKey);
      if (!clientPub || clientPub.byteLength !== 32) {
        return {
          replyTlv: encodeTlv8([
            [HAP_TLV.State, Buffer.from([2])],
            [HAP_TLV.Error, Buffer.from([HAP_PAIR_ERROR.Authentication])],
          ]),
        };
      }
      const eph = generateKeyPairSync('x25519');
      this.ephemeralPriv = eph.privateKey;
      this.ephemeralPubRaw = rawX25519PublicKey(eph.publicKey);
      this.clientEphemeralPubRaw = clientPub;

      this.sharedSecret = diffieHellman({
        privateKey: this.ephemeralPriv,
        publicKey: importRawX25519PublicKey(clientPub),
      });
      this.verifyEncryptKey = deriveHapKey(
        this.sharedSecret,
        'Pair-Verify-Encrypt-Salt',
        'Pair-Verify-Encrypt-Info',
      );

      const deviceIdBuf = Buffer.from(this.deviceId, 'utf8');
      const infoToSign = Buffer.concat([this.ephemeralPubRaw, deviceIdBuf, clientPub]);
      const signature = sign(null, infoToSign, this.identityPriv);
      const subTlv = encodeTlv8([
        [HAP_TLV.Identifier, deviceIdBuf],
        [HAP_TLV.Signature, signature],
      ]);
      const encrypted = chachaSeal(this.verifyEncryptKey, hapNonce('PV-Msg02'), subTlv);

      return {
        replyTlv: encodeTlv8([
          [HAP_TLV.State, Buffer.from([2])],
          [HAP_TLV.PublicKey, this.ephemeralPubRaw],
          [HAP_TLV.EncryptedData, encrypted],
        ]),
      };
    }

    if (state === 3 && this.verifyEncryptKey && this.sharedSecret && this.ephemeralPubRaw && this.clientEphemeralPubRaw) {
      const enc = tlv.get(HAP_TLV.EncryptedData);
      if (!enc) {
        return {
          replyTlv: encodeTlv8([
            [HAP_TLV.State, Buffer.from([4])],
            [HAP_TLV.Error, Buffer.from([HAP_PAIR_ERROR.Authentication])],
          ]),
        };
      }
      try {
        const plain = chachaOpen(this.verifyEncryptKey, hapNonce('PV-Msg03'), enc);
        const sub = decodeTlv8(plain);
        const clientIdBuf = sub.get(HAP_TLV.Identifier);
        const clientSig = sub.get(HAP_TLV.Signature);
        const clientLtpk = sub.get(HAP_TLV.PublicKey); // Optional transient pairing key
        if (!clientIdBuf || !clientSig) throw new Error('missing_client_proof');

        const clientId = clientIdBuf.toString('utf8');
        const pinnedKey = this.trustedClientKeys?.get(clientId);
        const verifyKeyRaw = pinnedKey ?? clientLtpk;
        if (!verifyKeyRaw) throw new Error('unknown_untrusted_client');
        const signedMaterial = Buffer.concat([
          this.clientEphemeralPubRaw,
          clientIdBuf,
          this.ephemeralPubRaw,
        ]);
        const valid = verify(null, signedMaterial, importRawEd25519PublicKey(verifyKeyRaw), clientSig);
        if (!valid) throw new Error('invalid_client_signature');

        const establishedKeys: AirPlayVerifiedSessionKeys = {
          peerId: clientId,
          controlWriteKey: deriveHapKey(this.sharedSecret, 'Control-Salt', 'Control-Read-Encryption-Key'),
          controlReadKey: deriveHapKey(this.sharedSecret, 'Control-Salt', 'Control-Write-Encryption-Key'),
          audioSessionKey: deriveHapKey(this.sharedSecret, 'AirPlay-Audio-Salt', 'AirPlay-Audio-Encryption-Key'),
          transientMode: !pinnedKey,
        };
        return {
          replyTlv: encodeTlv8([[HAP_TLV.State, Buffer.from([4])]]),
          establishedKeys,
        };
      } catch {
        return {
          replyTlv: encodeTlv8([
            [HAP_TLV.State, Buffer.from([4])],
            [HAP_TLV.Error, Buffer.from([HAP_PAIR_ERROR.Authentication])],
          ]),
        };
      }
    }

    return {
      replyTlv: encodeTlv8([
        [HAP_TLV.State, Buffer.from([4])],
        [HAP_TLV.Error, Buffer.from([HAP_PAIR_ERROR.Authentication])],
      ]),
    };
  }
}

/**
 * Client-side HAP Pair-Verify handshake initiator (M1->M2->M3->M4).
 */
export class AirPlayHapPairVerifyClient {
  private readonly identityPriv: KeyObject;
  private readonly identityPubRaw: Buffer;
  private readonly ephemeralPriv: KeyObject;
  private readonly ephemeralPubRaw: Buffer;
  private serverEphemeralPubRaw?: Buffer;
  private sharedSecret?: Buffer;
  private verifyEncryptKey?: Buffer;

  constructor(
    private readonly clientId: string,
    ed25519PrivateKeyPem?: string,
    private readonly expectedServerEd25519PubHex?: string,
  ) {
    if (ed25519PrivateKeyPem) {
      this.identityPriv = createPrivateKey(ed25519PrivateKeyPem);
      this.identityPubRaw = rawEd25519PublicKey(createPublicKey(this.identityPriv));
    } else {
      const kp = generateKeyPairSync('ed25519');
      this.identityPriv = kp.privateKey;
      this.identityPubRaw = rawEd25519PublicKey(kp.publicKey);
    }
    const eph = generateKeyPairSync('x25519');
    this.ephemeralPriv = eph.privateKey;
    this.ephemeralPubRaw = rawX25519PublicKey(eph.publicKey);
  }

  buildM1(): Buffer {
    return encodeTlv8([
      [HAP_TLV.State, Buffer.from([1])],
      [HAP_TLV.PublicKey, this.ephemeralPubRaw],
    ]);
  }

  processM2AndBuildM3(m2Tlv: Uint8Array): { readonly m3Tlv: Buffer; readonly serverId: string } {
    const tlv = decodeTlv8(m2Tlv);
    if (tlv.get(HAP_TLV.Error)) throw new Error('airplay_pair_verify_m2_error');
    const serverPub = tlv.get(HAP_TLV.PublicKey);
    const enc = tlv.get(HAP_TLV.EncryptedData);
    if (!serverPub || serverPub.byteLength !== 32 || !enc) {
      throw new Error('airplay_pair_verify_m2_malformed');
    }
    this.serverEphemeralPubRaw = serverPub;
    this.sharedSecret = diffieHellman({
      privateKey: this.ephemeralPriv,
      publicKey: importRawX25519PublicKey(serverPub),
    });
    this.verifyEncryptKey = deriveHapKey(
      this.sharedSecret,
      'Pair-Verify-Encrypt-Salt',
      'Pair-Verify-Encrypt-Info',
    );
    const plain = chachaOpen(this.verifyEncryptKey, hapNonce('PV-Msg02'), enc);
    const sub = decodeTlv8(plain);
    const serverIdBuf = sub.get(HAP_TLV.Identifier);
    const serverSig = sub.get(HAP_TLV.Signature);
    if (!serverIdBuf || !serverSig) throw new Error('airplay_pair_verify_m2_missing_sig');

    if (this.expectedServerEd25519PubHex) {
      const srvPubRaw = Buffer.from(this.expectedServerEd25519PubHex, 'hex');
      const material = Buffer.concat([serverPub, serverIdBuf, this.ephemeralPubRaw]);
      const ok = verify(null, material, importRawEd25519PublicKey(srvPubRaw), serverSig);
      if (!ok) throw new Error('airplay_pair_verify_server_signature_invalid');
    }

    const clientIdBuf = Buffer.from(this.clientId, 'utf8');
    const clientMat = Buffer.concat([this.ephemeralPubRaw, clientIdBuf, serverPub]);
    const clientSig = sign(null, clientMat, this.identityPriv);
    const subM3 = encodeTlv8([
      [HAP_TLV.Identifier, clientIdBuf],
      [HAP_TLV.Signature, clientSig],
      [HAP_TLV.PublicKey, this.identityPubRaw],
    ]);
    const encM3 = chachaSeal(this.verifyEncryptKey, hapNonce('PV-Msg03'), subM3);
    return {
      serverId: serverIdBuf.toString('utf8'),
      m3Tlv: encodeTlv8([
        [HAP_TLV.State, Buffer.from([3])],
        [HAP_TLV.EncryptedData, encM3],
      ]),
    };
  }

  finishM4(m4Tlv: Uint8Array, serverId: string): AirPlayVerifiedSessionKeys {
    const tlv = decodeTlv8(m4Tlv);
    if (tlv.get(HAP_TLV.State)?.[0] !== 4 || tlv.get(HAP_TLV.Error)) {
      throw new Error('airplay_pair_verify_m4_rejected');
    }
    if (!this.sharedSecret) throw new Error('airplay_pair_verify_not_initialized');
    return {
      peerId: serverId,
      controlWriteKey: deriveHapKey(this.sharedSecret, 'Control-Salt', 'Control-Write-Encryption-Key'),
      controlReadKey: deriveHapKey(this.sharedSecret, 'Control-Salt', 'Control-Read-Encryption-Key'),
      audioSessionKey: deriveHapKey(this.sharedSecret, 'AirPlay-Audio-Salt', 'AirPlay-Audio-Encryption-Key'),
      transientMode: !this.expectedServerEd25519PubHex,
    };
  }
}

/**
 * Seals an ordinary AirPlay RTP L16 packet with ChaCha20-Poly1305 authenticated encryption
 * (12-byte RTP header used as AAD, sequence+timestamp as nonce, tag appended).
 */
export function sealEncryptedAirPlayRtpPacket(
  rtpHeader12: Buffer,
  plainPayload: Buffer,
  audioSessionKey32: Buffer,
): Buffer {
  const nonce = Buffer.alloc(12, 0);
  rtpHeader12.copy(nonce, 4, 2, 10); // seq (2B) + timestamp (4B) + ssrc[0..1] (2B)
  const sealed = chachaSeal(audioSessionKey32, nonce, plainPayload, rtpHeader12);
  return Buffer.concat([rtpHeader12, sealed]);
}

export function openEncryptedAirPlayRtpPacket(
  packet: Buffer,
  audioSessionKey32: Buffer,
): { readonly rtpHeader12: Buffer; readonly plainPayload: Buffer } {
  if (packet.byteLength < 12 + 16) throw new Error('truncated_encrypted_airplay_rtp');
  const rtpHeader12 = packet.subarray(0, 12);
  const nonce = Buffer.alloc(12, 0);
  rtpHeader12.copy(nonce, 4, 2, 10);
  const plainPayload = chachaOpen(audioSessionKey32, nonce, packet.subarray(12), rtpHeader12);
  return { rtpHeader12, plainPayload };
}

/**
 * Generates Apple Home AirPlay 2 speaker onboarding descriptor (HAP Category 34 Audio Receiver /
 * Category 26 Speaker — never a fake switch or lightbulb).
 */
export function buildAppleHomeAirPlayAccessoryDescriptor(input: {
  readonly hubId: string;
  readonly friendlyName: string;
  readonly deviceMacId: string;
  readonly category: AirPlayReceiverCategory;
  readonly ed25519PublicKeyHex: string;
  readonly setupCode?: string;
}): {
  readonly hapCategoryId: number;
  readonly accessoryId: string;
  readonly setupId: string;
  readonly setupCode: string;
  readonly advertisedTxt: Readonly<Record<string, string>>;
  readonly supportedCapabilities: {
    readonly appleHomeRoomAssignment: true;
    readonly nativeAirPlayPicker: true;
    readonly volumeControl: true;
    readonly siriTargetRequiresAppleDeviceVerification: true;
    readonly protectedFairPlayDrm: false;
  };
} {
  const hash = createHash('sha256').update(`haus-apple-home-speaker:${input.hubId}`).digest();
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let setupId = '';
  for (let i = 0; i < 4; i++) setupId += alphabet[hash[i]! % alphabet.length];
  const hapCategoryId = input.category === 'receiver' ? 34 : input.category === 'tv' ? 31 : 26;
  const setupCode = input.setupCode ?? '412-88-319';

  return {
    hapCategoryId,
    accessoryId: input.deviceMacId.toUpperCase(),
    setupId,
    setupCode,
    advertisedTxt: {
      'c#': '1',
      ff: '0',
      id: input.deviceMacId.toUpperCase(),
      md: input.friendlyName,
      pv: '1.1',
      's#': '1',
      sf: '1',
      ci: String(hapCategoryId),
      sh: createHash('sha512')
        .update(`${setupId}${input.deviceMacId.toUpperCase()}`)
        .digest('base64')
        .slice(0, 6),
    },
    supportedCapabilities: {
      appleHomeRoomAssignment: true,
      nativeAirPlayPicker: true,
      volumeControl: true,
      siriTargetRequiresAppleDeviceVerification: true,
      protectedFairPlayDrm: false,
    },
  };
}
