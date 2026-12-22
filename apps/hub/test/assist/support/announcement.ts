/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { encodeDnsName } from '../../../src/commissioning/lan/dns.js';

/** What a Hue Bridge says over mDNS, to everybody or to one that asks it. */
export function announcement(address: string, called = 'Hue Bridge'): Buffer {
  const type = '_hue._tcp.local.';
  const name = `${called}.${type}`;
  const host = `${called.toLowerCase().replaceAll(' ', '-')}.local.`;
  const record = (owner: string, kind: number, data: Buffer) => {
    const head = Buffer.alloc(10);
    head.writeUInt16BE(kind, 0);
    head.writeUInt16BE(1, 2);
    head.writeUInt32BE(120, 4);
    head.writeUInt16BE(data.length, 8);
    return Buffer.concat([encodeDnsName(owner), head, data]);
  };
  const port = Buffer.alloc(6);
  port.writeUInt16BE(443, 4);
  const text = 'bridgeid=001788fffe000000';
  const records = [
    record(type, 12, encodeDnsName(name)),
    record(name, 33, Buffer.concat([port, encodeDnsName(host)])),
    record(name, 16, Buffer.concat([Buffer.from([text.length]), Buffer.from(text)])),
    record(host, 1, Buffer.from(address.split('.').map(Number))),
  ];
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0x8400, 2);
  header.writeUInt16BE(records.length, 6);
  return Buffer.concat([header, ...records]);
}
