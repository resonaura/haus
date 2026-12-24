/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomBytes } from 'node:crypto';
import { get } from 'node:http';
import type { Socket } from 'node:net';

const TEXT = 1;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

/**
 * A live channel to the DevTools of a browser. Chromium before 2015 wants `Connection: Upgrade` in
 * exactly these letters, and Node's own WebSocket writes them small.
 */
export class DevToolsSocket {
  onText: (text: string) => void = () => undefined;
  onClose: () => void = () => undefined;
  private rest: Buffer = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private readonly wire: Socket;

  private constructor(wire: Socket, first: Buffer) {
    this.wire = wire;
    wire.on('data', (bytes: Buffer) => this.hear(bytes));
    wire.on('close', () => this.onClose());
    wire.on('error', () => wire.destroy());
    if (first.length) this.hear(first);
  }

  static open(address: string): Promise<DevToolsSocket> {
    return new Promise((done, fail) => {
      const request = get(address.replace(/^ws:/, 'http:'), {
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
        },
      });
      request.on('upgrade', (_response, wire: Socket, first) =>
        done(new DevToolsSocket(wire, first)),
      );
      request.on('response', ({ statusCode }) => {
        request.destroy();
        fail(new Error(`${address} answers ${statusCode} and opens no channel.`));
      });
      request.on('error', fail);
    });
  }

  send(text: string): void {
    this.write(TEXT, Buffer.from(text));
  }

  close(): void {
    this.wire.destroy();
  }

  private write(kind: number, body: Buffer): void {
    const long = body.length > 0xffff ? 10 : body.length > 125 ? 4 : 2;
    const head = Buffer.alloc(long);
    head[0] = 0x80 | kind;
    head[1] = 0x80 | (long === 10 ? 127 : long === 4 ? 126 : body.length);
    if (long === 4) head.writeUInt16BE(body.length, 2);
    if (long === 10) head.writeBigUInt64BE(BigInt(body.length), 2);
    const mask = randomBytes(4);
    this.wire.write(
      Buffer.concat([head, mask, body.map((byte, index) => byte ^ (mask[index % 4] ?? 0))]),
    );
  }

  private hear(bytes: Buffer): void {
    this.rest = Buffer.concat([this.rest, bytes]);
    for (;;) {
      const { rest } = this;
      if (rest.length < 2) return;
      const short = rest.readUInt8(1) & 0x7f;
      const start = short === 127 ? 10 : short === 126 ? 4 : 2;
      if (rest.length < start) return;
      const size =
        short === 127
          ? Number(rest.readBigUInt64BE(2))
          : short === 126
            ? rest.readUInt16BE(2)
            : short;
      if (rest.length < start + size) return;
      const kind = rest.readUInt8(0);
      const body = rest.subarray(start, start + size);
      this.rest = rest.subarray(start + size);
      if ((kind & 15) === CLOSE) return this.close();
      if ((kind & 15) === PING) this.write(PONG, body);
      if ((kind & 15) > TEXT) continue;
      this.parts.push(body);
      if (!(kind & 0x80)) continue;
      const text = Buffer.concat(this.parts).toString();
      this.parts = [];
      this.onText(text);
    }
  }
}
