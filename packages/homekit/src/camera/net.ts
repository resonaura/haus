/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { once } from 'node:events';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { privateIp } from '@haus/media/camera';

const privateV4 = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const virtualInterface =
  /^(?:lo|docker\d*|br-[a-f0-9]+|veth[a-f0-9]+|virbr\d*|tun\d*|tap\d*|utun\d*|bridge\d*|vmnet\d*|awdl\d*|llw\d*|ap\d*|tailscale\d*|wg\d*|dummy\d*|vethernet(?:\s|\(|$)|wsl\d*)/i;

export const LOCAL_MEDIA_NODE_ID = 'local-camera-runtime';

export function isLocalMediaNode(nodeId: string | undefined): boolean {
  return nodeId === LOCAL_MEDIA_NODE_ID;
}

/** Positive 31-bit SSRC matching HAP-NodeJS and signed-int32 FFmpeg builds. */
export function generateSsrc(): number {
  return randomBytes(4).readUInt32BE() & 0x7fffffff || 1;
}

/** Normalize IPv4-mapped IPv6 and strip IPv6 zone suffixes for peer matching. */
export function normalizeIp(value: string): string {
  return value
    .replace(/^::ffff:/i, '')
    .replace(/%.*$/, '')
    .toLowerCase();
}

/** Allow LAN private and link-local IPv4/IPv6 targets while denying public addresses. */
export function lanTargetIp(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 128 || /\s/.test(value)) return false;
  const zoneIndex = value.indexOf('%');
  const host = zoneIndex >= 0 ? value.slice(0, zoneIndex) : value;
  const zone = zoneIndex >= 0 ? value.slice(zoneIndex + 1) : '';
  if (zoneIndex >= 0 && !/^[a-zA-Z0-9._-]{1,32}$/.test(zone)) return false;
  const version = isIP(host);
  if (version === 4) {
    if (zoneIndex >= 0) return false;
    return privateIp(host) || host.startsWith('169.254.');
  }
  if (version === 6) {
    const linkLocal = /^fe[89ab][0-9a-f]:/i.test(host);
    if (zoneIndex >= 0 && !linkLocal) return false;
    return privateIp(host) || linkLocal;
  }
  return false;
}

/** Pick a host LAN IPv4 address, preferring physical interfaces over VM/VPN/Docker bridges. */
export function selectHomeKitLanAddress(
  configured?: string,
  interfaces = networkInterfaces(),
): string {
  const assigned = Object.entries(interfaces).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter((item) => item.family === 'IPv4' && !item.internal && privateV4(item.address))
      .map((item) => ({ name, address: item.address })),
  );
  if (configured) {
    if (!assigned.some((item) => item.address === configured))
      throw Error('Choose a Home Assistant LAN address in the Haus add-on options.');
    return configured;
  }
  const nonDocker = assigned.filter((item) => !/^172\.(17|18|30)\./.test(item.address));
  const selected =
    nonDocker.find((item) => !virtualInterface.test(item.name.trim())) ?? nonDocker[0];
  if (!selected) throw Error('HomeKit needs Home Assistant host networking and a LAN address.');
  return selected.address;
}

/** Bind the first free UDP port inside the configured HomeKit RTP range. */
export async function bindHomeKitRtpPort(
  range: [number, number],
  protocol: 'udp4' | 'udp6',
): Promise<dgram.Socket> {
  const [first, last] = range;
  for (let number = first; number <= last; number++) {
    const socket = dgram.createSocket(protocol);
    try {
      socket.bind(number);
      await once(socket, 'listening');
      return socket;
    } catch (error) {
      try {
        socket.close();
      } catch {}
      if (
        !(error instanceof Error && 'code' in error && error.code === 'EADDRINUSE') ||
        number === last
      )
        throw error;
    }
  }
  throw Error('homekit_ports_busy');
}

/** Redact URLs, credentials, SRTP params, and IP addresses before emitting diagnostics. */
export function redactHomeKitError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  return raw
    .replace(/\b(?:rtsps?|https?|srtp):\/\/[^\s'"<>]+/gi, '[redacted-url]')
    .replace(/-srtp_out_params\s+\S+/gi, '-srtp_out_params [redacted]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[redacted-ip]')
    .replace(/(?:\b[0-9a-f]{1,4}:){3,}[0-9a-f:%]*|\b[0-9a-f]{0,4}::[0-9a-f:%]*/gi, '[redacted-ip]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}
