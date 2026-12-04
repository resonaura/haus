/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type BplistValue =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | readonly BplistValue[]
  | { readonly [key: string]: BplistValue };

const MAGIC = Buffer.from('bplist00', 'ascii');

function writeUintBE(value: number, byteLen: number): Buffer {
  const buf = Buffer.alloc(byteLen);
  let v = value;
  for (let i = byteLen - 1; i >= 0; i--) {
    buf[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  return buf;
}

function readUintBE(buf: Buffer, offset: number, byteLen: number): number {
  let v = 0;
  for (let i = 0; i < byteLen; i++) {
    v = v * 256 + (buf[offset + i] ?? 0);
  }
  return v;
}

function encodeIntObject(val: number | bigint): Buffer {
  const big = typeof val === 'bigint' ? val : BigInt(Math.trunc(val));
  if (big < 0n) {
    const out = Buffer.alloc(9);
    out[0] = 0x13; // 8-byte signed big-endian integer
    out.writeBigInt64BE(big, 1);
    return out;
  }
  if (big <= 0xffn) return Buffer.from([0x10, Number(big)]);
  if (big <= 0xffffn) {
    const out = Buffer.alloc(3);
    out[0] = 0x11;
    out.writeUInt16BE(Number(big), 1);
    return out;
  }
  if (big <= 0xffffffffn) {
    const out = Buffer.alloc(5);
    out[0] = 0x12;
    out.writeUInt32BE(Number(big), 1);
    return out;
  }
  const out = Buffer.alloc(9);
  out[0] = 0x13;
  out.writeBigUInt64BE(big, 1);
  return out;
}

function encodeLengthHeader(typeNibble: number, count: number): Buffer {
  if (count < 15) return Buffer.from([(typeNibble << 4) | count]);
  return Buffer.concat([Buffer.from([(typeNibble << 4) | 0x0f]), encodeIntObject(count)]);
}

function isAscii(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

/**
 * Encodes a JavaScript object/value tree into Apple binary property list (`bplist00`) format.
 */
export function encodeBplist(root: BplistValue): Buffer {
  const objects: BplistValue[] = [];
  const collect = (val: BplistValue): number => {
    const idx = objects.length;
    objects.push(val);
    if (Array.isArray(val)) {
      for (const item of val) collect(item);
    } else if (val && typeof val === 'object' && !(val instanceof Uint8Array)) {
      const entries = Object.entries(val);
      for (const [k] of entries) collect(k);
      for (const [, v] of entries) collect(v);
    }
    return idx;
  };
  collect(root);

  const objectRefSize = objects.length <= 0xff ? 1 : objects.length <= 0xffff ? 2 : 4;
  const serialized: Buffer[] = Array.from({ length: objects.length });
  let cursor = 0;

  const encodeNode = (val: BplistValue): number => {
    const myIdx = cursor++;
    if (val === null || val === undefined) {
      serialized[myIdx] = Buffer.from([0x00]);
    } else if (typeof val === 'boolean') {
      serialized[myIdx] = Buffer.from([val ? 0x09 : 0x08]);
    } else if (typeof val === 'bigint') {
      serialized[myIdx] = encodeIntObject(val);
    } else if (typeof val === 'number') {
      if (Number.isInteger(val) && Number.isSafeInteger(val)) {
        serialized[myIdx] = encodeIntObject(val);
      } else {
        const out = Buffer.alloc(9);
        out[0] = 0x23; // 64-bit IEEE float
        out.writeDoubleBE(val, 1);
        serialized[myIdx] = out;
      }
    } else if (typeof val === 'string') {
      if (isAscii(val)) {
        const body = Buffer.from(val, 'ascii');
        serialized[myIdx] = Buffer.concat([encodeLengthHeader(0x5, body.length), body]);
      } else {
        const body = Buffer.alloc(val.length * 2);
        for (let i = 0; i < val.length; i++) body.writeUInt16BE(val.charCodeAt(i), i * 2);
        serialized[myIdx] = Buffer.concat([encodeLengthHeader(0x6, val.length), body]);
      }
    } else if (val instanceof Uint8Array) {
      const body = Buffer.from(val);
      serialized[myIdx] = Buffer.concat([encodeLengthHeader(0x4, body.length), body]);
    } else if (Array.isArray(val)) {
      const childRefs = val.map((item) => writeUintBE(encodeNode(item), objectRefSize));
      serialized[myIdx] = Buffer.concat([encodeLengthHeader(0xa, val.length), ...childRefs]);
    } else {
      const entries = Object.entries(val);
      const keyRefs = entries.map(([k]) => writeUintBE(encodeNode(k), objectRefSize));
      const valRefs = entries.map(([, v]) => writeUintBE(encodeNode(v), objectRefSize));
      serialized[myIdx] = Buffer.concat([
        encodeLengthHeader(0xd, entries.length),
        ...keyRefs,
        ...valRefs,
      ]);
    }
    return myIdx;
  };
  encodeNode(root);

  const offsets: number[] = [];
  let pos = MAGIC.length;
  for (const buf of serialized) {
    offsets.push(pos);
    pos += buf.length;
  }
  const offsetTableOffset = pos;
  const offsetIntSize =
    offsetTableOffset <= 0xff
      ? 1
      : offsetTableOffset <= 0xffff
        ? 2
        : offsetTableOffset <= 0xffffffff
          ? 4
          : 8;
  const offsetTable = Buffer.concat(offsets.map((off) => writeUintBE(off, offsetIntSize)));

  const trailer = Buffer.alloc(32, 0);
  trailer[6] = offsetIntSize;
  trailer[7] = objectRefSize;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(0n, 16); // topObject = 0
  trailer.writeBigUInt64BE(BigInt(offsetTableOffset), 24);

  return Buffer.concat([MAGIC, ...serialized, offsetTable, trailer]);
}

/**
 * Decodes an Apple binary property list (`bplist00`) buffer into JavaScript values.
 */
export function decodeBplist(buf: Buffer): BplistValue {
  if (buf.length < 40 || !buf.subarray(0, 8).equals(MAGIC)) {
    throw new Error('invalid_bplist_header');
  }
  const trailerStart = buf.length - 32;
  const offsetIntSize = buf[trailerStart + 6]!;
  const objectRefSize = buf[trailerStart + 7]!;
  const numObjects = Number(buf.readBigUInt64BE(trailerStart + 8));
  const topObject = Number(buf.readBigUInt64BE(trailerStart + 16));
  const offsetTableOffset = Number(buf.readBigUInt64BE(trailerStart + 24));
  if (
    numObjects <= 0 ||
    numObjects > 100_000 ||
    offsetTableOffset + numObjects * offsetIntSize > trailerStart
  ) {
    throw new Error('corrupt_bplist_trailer');
  }

  const offsets: number[] = Array.from({ length: numObjects });
  for (let i = 0; i < numObjects; i++) {
    offsets[i] = readUintBE(buf, offsetTableOffset + i * offsetIntSize, offsetIntSize);
  }

  const readIntAt = (pos: number): { value: number; next: number } => {
    const marker = buf[pos]!;
    const byteCount = 1 << (marker & 0x0f);
    if (byteCount === 8) {
      return { value: Number(buf.readBigInt64BE(pos + 1)), next: pos + 9 };
    }
    return { value: readUintBE(buf, pos + 1, byteCount), next: pos + 1 + byteCount };
  };

  const readCount = (pos: number, info: number): { count: number; next: number } => {
    if (info < 0x0f) return { count: info, next: pos + 1 };
    const res = readIntAt(pos + 1);
    return { count: res.value, next: res.next };
  };

  const parseObj = (idx: number, depth = 0): BplistValue => {
    if (depth > 32 || idx < 0 || idx >= numObjects) throw new Error('invalid_bplist_ref');
    const pos = offsets[idx]!;
    const marker = buf[pos]!;
    const type = (marker & 0xf0) >> 4;
    const info = marker & 0x0f;
    if (type === 0x0) {
      if (info === 0x8) return false;
      if (info === 0x9) return true;
      return null;
    }
    if (type === 0x1) return readIntAt(pos).value;
    if (type === 0x2) {
      const size = 1 << info;
      if (size === 4) return buf.readFloatBE(pos + 1);
      if (size === 8) return buf.readDoubleBE(pos + 1);
      return 0;
    }
    if (type === 0x3) return buf.readDoubleBE(pos + 1); // date
    if (type === 0x4) {
      const { count, next } = readCount(pos, info);
      return Buffer.from(buf.subarray(next, next + count));
    }
    if (type === 0x5) {
      const { count, next } = readCount(pos, info);
      return buf.subarray(next, next + count).toString('ascii');
    }
    if (type === 0x6) {
      const { count, next } = readCount(pos, info);
      let s = '';
      for (let i = 0; i < count; i++) s += String.fromCharCode(buf.readUInt16BE(next + i * 2));
      return s;
    }
    if (type === 0xa || type === 0xc) {
      const { count, next } = readCount(pos, info);
      const arr: BplistValue[] = [];
      for (let i = 0; i < count; i++) {
        arr.push(parseObj(readUintBE(buf, next + i * objectRefSize, objectRefSize), depth + 1));
      }
      return arr;
    }
    if (type === 0xd) {
      const { count, next } = readCount(pos, info);
      const out: Record<string, BplistValue> = {};
      const valStart = next + count * objectRefSize;
      for (let i = 0; i < count; i++) {
        const k = String(
          parseObj(readUintBE(buf, next + i * objectRefSize, objectRefSize), depth + 1),
        );
        const v = parseObj(readUintBE(buf, valStart + i * objectRefSize, objectRefSize), depth + 1);
        out[k] = v;
      }
      return out;
    }
    return null;
  };

  return parseObj(topObject);
}
