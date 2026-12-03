/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { ReplayProtectionWindow, type MediaCodecId } from '@haus/core/media';

export const HAUS_MAGIC = 0x48415553; // "HAUS"
export const HAUS_SALT_PREAMBLE_MAGIC = 0x48534c54; // "HSLT"
export const HAUS_CONNECTION_SALT_BYTES = 16;
export const HAUS_SALT_PREAMBLE_BYTES = 4 + HAUS_CONNECTION_SALT_BYTES;
export const HAUS_WIRE_VERSION = 1;
export const HEADER_BYTES = 24;
export const GCM_TAG_BYTES = 16;
export const MAX_PAYLOAD_BYTES = 256 * 1024;
export const DEFAULT_MAX_FRAMES_PER_KEY = 0x0fffffff; // Well below 2^32 GCM sequence wrap

export function encodeConnectionSaltPreamble(connectionSalt: Uint8Array): Buffer {
  if (connectionSalt.byteLength !== HAUS_CONNECTION_SALT_BYTES) {
    throw new Error('invalid_connection_salt_length');
  }
  const out = Buffer.allocUnsafe(HAUS_SALT_PREAMBLE_BYTES);
  out.writeUInt32BE(HAUS_SALT_PREAMBLE_MAGIC, 0);
  Buffer.from(connectionSalt.buffer, connectionSalt.byteOffset, connectionSalt.byteLength).copy(
    out,
    4,
  );
  return out;
}

export function buildPerConnectionHkdfSalt(
  homeId: string,
  epoch: number,
  connectionSalt: Uint8Array,
): Buffer {
  return Buffer.concat([
    Buffer.from(`haus-media-conn-v2:${homeId}:e${epoch}:`, 'utf8'),
    Buffer.from(connectionSalt.buffer, connectionSalt.byteOffset, connectionSalt.byteLength),
  ]);
}

export enum HausWirePacketKind {
  Hello = 1,
  AudioPcm = 2,
  AudioEncoded = 3,
  ClockProbe = 4,
  ClockReply = 5,
  ControlJson = 6,
  Goodbye = 7,
}

export interface HausMediaWireFrame {
  readonly kind: HausWirePacketKind;
  readonly flags: number;
  readonly sequence: number;
  readonly ptsUs: bigint;
  readonly payload: Uint8Array;
}

export interface HausSessionKeyMaterial {
  readonly key: Buffer;
  readonly nonceSalt: Buffer; // 4 bytes prefix + 8 bytes sequence = 12-byte GCM IV
  readonly epoch: number;
}

export interface HausTransportKeyContext {
  readonly homeId?: string;
  readonly peerId?: string;
  readonly epoch?: number;
  readonly salt?: Uint8Array | string;
}

export interface HausTransportCapabilitiesHello {
  readonly sessionId: string;
  readonly homeId?: string;
  readonly peerId?: string;
  readonly codec: MediaCodecId;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bidirectional: boolean;
}

/**
 * Derives standard HKDF-SHA256 AES-256-GCM key material from a shared Hub/client session secret,
 * bound to homeId, sessionId, direction, peerId, and key rotation epoch.
 * Never invents proprietary cryptography.
 */
export function deriveHausTransportKey(
  sharedSecret: Uint8Array | string,
  sessionId: string,
  direction: 'c2s' | 's2c',
  context: HausTransportKeyContext = {},
): HausSessionKeyMaterial {
  const ikm =
    typeof sharedSecret === 'string'
      ? Buffer.from(sharedSecret, 'utf8')
      : Buffer.from(sharedSecret);
  const homeId = context.homeId ?? 'home-default';
  const epoch = Math.max(0, Math.floor(context.epoch ?? 0));
  const peerSuffix = context.peerId ? `:peer=${context.peerId}` : '';
  const salt =
    context.salt !== undefined
      ? typeof context.salt === 'string'
        ? Buffer.from(context.salt, 'utf8')
        : Buffer.from(context.salt)
      : Buffer.from(`haus-media-salt-v1:${homeId}:e${epoch}`, 'utf8');
  const info = Buffer.from(
    `haus-media-v1:${homeId}:${sessionId}:${direction}:e${epoch}${peerSuffix}`,
    'utf8',
  );
  const okm = Buffer.from(hkdfSync('sha256', ikm, salt, info, 36));
  return {
    key: okm.subarray(0, 32),
    nonceSalt: okm.subarray(32, 36),
    epoch,
  };
}

export function wipeHausKeyMaterial(material: HausSessionKeyMaterial): void {
  material.key.fill(0);
  material.nonceSalt.fill(0);
}

function buildIv(nonceSalt: Buffer, sequence: number): Buffer {
  const iv = Buffer.allocUnsafe(12);
  nonceSalt.copy(iv, 0, 0, 4);
  iv.writeBigUInt64BE(BigInt(sequence), 4);
  return iv;
}

/**
 * Seals a Haus media frame using AES-256-GCM with the 24-byte header authenticated via AAD.
 */
export function encodeEncryptedHausFrame(
  frame: HausMediaWireFrame,
  keyMaterial: HausSessionKeyMaterial,
): Buffer {
  if (frame.payload.byteLength > MAX_PAYLOAD_BYTES) {
    throw new Error('haus_frame_payload_too_large');
  }
  if (!Number.isSafeInteger(frame.sequence) || frame.sequence < 0) {
    throw new Error('invalid_haus_frame_sequence');
  }

  const header = Buffer.allocUnsafe(HEADER_BYTES);
  header.writeUInt32BE(HAUS_MAGIC, 0);
  header.writeUInt8(HAUS_WIRE_VERSION, 4);
  header.writeUInt8(frame.kind, 5);
  header.writeUInt16BE(frame.flags & 0xffff, 6);
  header.writeUInt32BE(frame.sequence >>> 0, 8);
  header.writeBigInt64BE(frame.ptsUs, 12);
  header.writeUInt32BE(frame.payload.byteLength + GCM_TAG_BYTES, 20);

  const iv = buildIv(keyMaterial.nonceSalt, frame.sequence);
  const cipher = createCipheriv('aes-256-gcm', keyMaterial.key, iv);
  cipher.setAAD(header);
  const enc = Buffer.concat([cipher.update(frame.payload), cipher.final()]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([header, enc, tag]);
}

/**
 * Verifies anti-replay sequence numbers, authenticates AAD header + GCM tag, and decrypts payload.
 */
export function decodeEncryptedHausFrame(
  packet: Uint8Array,
  keyMaterial: HausSessionKeyMaterial,
  replayWindow?: ReplayProtectionWindow,
): HausMediaWireFrame {
  const buf = Buffer.isBuffer(packet)
    ? packet
    : Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength);
  if (buf.byteLength < HEADER_BYTES + GCM_TAG_BYTES) {
    throw new Error('truncated_haus_frame');
  }
  if (buf.readUInt32BE(0) !== HAUS_MAGIC) {
    throw new Error('invalid_haus_magic');
  }
  if (buf.readUInt8(4) !== HAUS_WIRE_VERSION) {
    throw new Error('unsupported_haus_wire_version');
  }

  const kind = buf.readUInt8(5) as HausWirePacketKind;
  const flags = buf.readUInt16BE(6);
  const sequence = buf.readUInt32BE(8);
  const ptsUs = buf.readBigInt64BE(12);
  const bodyLen = buf.readUInt32BE(20);

  if (bodyLen < GCM_TAG_BYTES || bodyLen > MAX_PAYLOAD_BYTES + GCM_TAG_BYTES) {
    throw new Error('invalid_haus_body_length');
  }
  if (buf.byteLength < HEADER_BYTES + bodyLen) {
    throw new Error('incomplete_haus_frame');
  }

  const header = buf.subarray(0, HEADER_BYTES);
  const ciphertext = buf.subarray(HEADER_BYTES, HEADER_BYTES + bodyLen - GCM_TAG_BYTES);
  const tag = buf.subarray(HEADER_BYTES + bodyLen - GCM_TAG_BYTES, HEADER_BYTES + bodyLen);

  const iv = buildIv(keyMaterial.nonceSalt, sequence);
  const decipher = createDecipheriv('aes-256-gcm', keyMaterial.key, iv);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  if (replayWindow && !replayWindow.accept(sequence)) {
    throw new Error('replayed_or_stale_haus_frame');
  }

  return { kind, flags, sequence, ptsUs, payload: plain };
}

export function float32ToBytesLE(samples: Float32Array): Uint8Array {
  const out = Buffer.allocUnsafe(samples.length * 4);
  for (let i = 0; i < samples.length; i++) {
    out.writeFloatLE(samples[i]!, i * 4);
  }
  return out;
}

export function bytesLEToFloat32(bytes: Uint8Array): Float32Array {
  const buf = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.floor(buf.byteLength / 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = buf.readFloatLE(i * 4);
  }
  return out;
}

/**
 * Incremental stream deframer for authenticated Native Haus TCP/TLS/loopback sockets.
 */
export class HausWireStreamParser {
  private buffer: Buffer = Buffer.alloc(0);
  private replay = new ReplayProtectionWindow();
  private currentKey: HausSessionKeyMaterial;

  constructor(
    keyMaterial: HausSessionKeyMaterial,
    private readonly resolveEpochKey?: (epoch: number) => HausSessionKeyMaterial,
    private readonly seenAuthTags?: Set<string>,
  ) {
    this.currentKey = keyMaterial;
  }

  rotateKey(nextKey: HausSessionKeyMaterial): void {
    this.currentKey = nextKey;
    this.replay = new ReplayProtectionWindow();
  }

  push(chunk: Buffer): HausMediaWireFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: HausMediaWireFrame[] = [];

    while (this.buffer.length >= HEADER_BYTES) {
      if (this.buffer.readUInt32BE(0) !== HAUS_MAGIC) {
        this.buffer = Buffer.alloc(0);
        throw new Error('invalid_haus_magic');
      }
      const bodyLen = this.buffer.readUInt32BE(20);
      if (bodyLen < GCM_TAG_BYTES || bodyLen > MAX_PAYLOAD_BYTES + GCM_TAG_BYTES) {
        this.buffer = Buffer.alloc(0);
        throw new Error('invalid_haus_body_length');
      }
      const total = HEADER_BYTES + bodyLen;
      if (this.buffer.length < total) break;

      const slice = this.buffer.subarray(0, total);
      this.buffer = this.buffer.subarray(total);
      const frameEpoch = slice.readUInt16BE(6) & 0xff;
      if (frameEpoch > this.currentKey.epoch && this.resolveEpochKey) {
        this.rotateKey(this.resolveEpochKey(frameEpoch));
      } else if (frameEpoch < this.currentKey.epoch) {
        throw new Error('retired_haus_key_epoch');
      }
      const tagHex = slice.subarray(total - GCM_TAG_BYTES, total).toString('hex');
      if (this.seenAuthTags?.has(tagHex)) {
        throw new Error('replayed_haus_wire_packet');
      }
      const decoded = decodeEncryptedHausFrame(slice, this.currentKey, this.replay);
      if (this.seenAuthTags) {
        if (this.seenAuthTags.size >= 8192) {
          const oldest = this.seenAuthTags.values().next().value;
          if (oldest) this.seenAuthTags.delete(oldest);
        }
        this.seenAuthTags.add(tagHex);
      }
      frames.push(decoded);
    }

    return frames;
  }
}

export function generateEphemeralMediaSecret(): string {
  return randomBytes(32).toString('hex');
}
