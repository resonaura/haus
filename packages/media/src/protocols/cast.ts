/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { generateKeyPairSync, sign } from 'node:crypto';
import type { ProtocolTrustClassification } from '@haus/core/media';

export * from './tls-dev-cert.js';
export * from './cast-transport.js';

export const CAST_NAMESPACES = {
  Connection: 'urn:x-cast:com.google.cast.tp.connection',
  Heartbeat: 'urn:x-cast:com.google.cast.tp.heartbeat',
  DeviceAuth: 'urn:x-cast:com.google.cast.tp.deviceauth',
  Receiver: 'urn:x-cast:com.google.cast.receiver',
  Media: 'urn:x-cast:com.google.cast.media',
} as const;

export const DEFAULT_MEDIA_RECEIVER_APP_ID = 'CC1AD845';

export interface CastWireMessage {
  readonly protocolVersion: 0;
  readonly sourceId: string;
  readonly destinationId: string;
  readonly namespace: string;
  readonly payloadType: 'STRING' | 'BINARY';
  readonly payloadUtf8?: string;
  readonly payloadBinary?: Uint8Array;
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function decodeVarint(buf: Buffer, offset: number): { value: number; nextOffset: number } {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, nextOffset: pos };
    }
    shift += 7;
    if (shift > 35) throw new Error('invalid_cast_varint');
  }
  throw new Error('truncated_cast_varint');
}

function encodeLengthDelimitedField(fieldNumber: number, data: Uint8Array): Buffer {
  const tag = (fieldNumber << 3) | 2;
  return Buffer.concat([encodeVarint(tag), encodeVarint(data.byteLength), Buffer.from(data)]);
}

function encodeVarintField(fieldNumber: number, value: number): Buffer {
  const tag = (fieldNumber << 3) | 0;
  return Buffer.concat([encodeVarint(tag), encodeVarint(value)]);
}

/**
 * Encodes a `CASTV2` `CastMessage` protobuf prefixed with its 4-byte big-endian length.
 */
export function encodeCastV2Packet(msg: CastWireMessage): Buffer {
  const isBinary = msg.payloadType === 'BINARY';
  const parts: Buffer[] = [
    encodeVarintField(1, 0), // protocol_version = CASTV2_1_0
    encodeLengthDelimitedField(2, Buffer.from(msg.sourceId, 'utf8')),
    encodeLengthDelimitedField(3, Buffer.from(msg.destinationId, 'utf8')),
    encodeLengthDelimitedField(4, Buffer.from(msg.namespace, 'utf8')),
    encodeVarintField(5, isBinary ? 1 : 0),
  ];
  if (isBinary && msg.payloadBinary) {
    parts.push(encodeLengthDelimitedField(7, msg.payloadBinary));
  } else {
    parts.push(encodeLengthDelimitedField(6, Buffer.from(msg.payloadUtf8 ?? '', 'utf8')));
  }
  const body = Buffer.concat(parts);
  const lenPrefix = Buffer.allocUnsafe(4);
  lenPrefix.writeUInt32BE(body.byteLength, 0);
  return Buffer.concat([lenPrefix, body]);
}

export function decodeCastV2Packet(packet: Uint8Array): CastWireMessage {
  const buf = Buffer.isBuffer(packet)
    ? packet
    : Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength);
  if (buf.byteLength < 4) throw new Error('truncated_cast_header');
  const len = buf.readUInt32BE(0);
  if (len > 128 * 1024 || buf.byteLength < 4 + len) {
    throw new Error('invalid_cast_frame_length');
  }
  const body = buf.subarray(4, 4 + len);

  let pos = 0;
  let sourceId = '';
  let destinationId = '';
  let namespace = '';
  let payloadType: 'STRING' | 'BINARY' = 'STRING';
  let payloadUtf8: string | undefined;
  let payloadBinary: Uint8Array | undefined;

  while (pos < body.length) {
    const tagRes = decodeVarint(body, pos);
    pos = tagRes.nextOffset;
    const fieldNo = tagRes.value >>> 3;
    const wireType = tagRes.value & 0x07;

    if (wireType === 0) {
      const valRes = decodeVarint(body, pos);
      pos = valRes.nextOffset;
      if (fieldNo === 5) payloadType = valRes.value === 1 ? 'BINARY' : 'STRING';
    } else if (wireType === 2) {
      const lenRes = decodeVarint(body, pos);
      pos = lenRes.nextOffset;
      if (pos + lenRes.value > body.length) throw new Error('truncated_cast_field');
      const slice = body.subarray(pos, pos + lenRes.value);
      pos += lenRes.value;
      if (fieldNo === 2) sourceId = slice.toString('utf8');
      else if (fieldNo === 3) destinationId = slice.toString('utf8');
      else if (fieldNo === 4) namespace = slice.toString('utf8');
      else if (fieldNo === 6) payloadUtf8 = slice.toString('utf8');
      else if (fieldNo === 7) payloadBinary = new Uint8Array(slice);
    } else {
      throw new Error('unsupported_cast_wire_type');
    }
  }

  return {
    protocolVersion: 0,
    sourceId,
    destinationId,
    namespace,
    payloadType,
    ...(payloadUtf8 !== undefined ? { payloadUtf8 } : {}),
    ...(payloadBinary !== undefined ? { payloadBinary } : {}),
  };
}

export function buildCastLoadMediaMessage(input: {
  readonly requestId: number;
  readonly sessionId: string;
  readonly contentId: string;
  readonly contentType: string;
  readonly streamType: 'BUFFERED' | 'LIVE';
  readonly title?: string;
  readonly artist?: string;
  readonly artworkUrl?: string;
  readonly autoplay?: boolean;
}): CastWireMessage {
  const payload = {
    type: 'LOAD',
    requestId: input.requestId,
    sessionId: input.sessionId,
    autoplay: input.autoplay !== false,
    media: {
      contentId: input.contentId,
      contentType: input.contentType,
      streamType: input.streamType,
      metadata: {
        metadataType: 3, // MusicTrackMediaMetadata
        ...(input.title ? { title: input.title } : {}),
        ...(input.artist ? { artist: input.artist } : {}),
        ...(input.artworkUrl ? { images: [{ url: input.artworkUrl }] } : {}),
      },
    },
  };
  return {
    protocolVersion: 0,
    sourceId: 'sender-0',
    destinationId: input.sessionId,
    namespace: CAST_NAMESPACES.Media,
    payloadType: 'STRING',
    payloadUtf8: JSON.stringify(payload),
  };
}

/**
 * Open Screen-style Cast receiver trust profile (Section 8.3).
 * Explicitly classifies developer-certificate mode as `experimental-dev-cert` and never
 * distributes extracted hardware certificates or falsely claims stock Chrome/Android Cast certification.
 */
export interface OpenScreenReceiverIdentity {
  readonly deviceUuid: string;
  readonly publicKeySpkiDer: Buffer;
  readonly trustClassification: ProtocolTrustClassification;
  readonly compatibleWithOpenScreenDevSenders: true;
  readonly stockChromecastCertified: false;
  signAuthChallenge(nonce: Uint8Array): Buffer;
}

export function createOpenScreenDeveloperReceiverIdentity(
  deviceUuid: string,
): OpenScreenReceiverIdentity {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeySpkiDer = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }));

  return {
    deviceUuid,
    publicKeySpkiDer,
    trustClassification: 'experimental-dev-cert',
    compatibleWithOpenScreenDevSenders: true,
    stockChromecastCertified: false,
    signAuthChallenge(nonce: Uint8Array): Buffer {
      const toSign = Buffer.concat([Buffer.from(nonce), publicKeySpkiDer]);
      return sign('sha256', toSign, privateKey);
    },
  };
}
