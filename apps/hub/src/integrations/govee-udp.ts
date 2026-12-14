/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Single shared UDP 4001/4002/4003 LAN transport for HausGoveeCore.
 * Eliminates duplicate socket conflicts between legacy Govee2MQTT and Homebridge Govee.
 */

import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { isPrivateIpv4, type GoveeLanDiscoveryEvent, type GoveeLanPort } from '@haus/core';

export interface GoveeUdpLanOptions {
  readonly multicastAddress?: string;
  readonly discoveryPort?: number;
  readonly listenPort?: number;
  readonly controlPort?: number;
  readonly bindAddress?: string;
  readonly scanWindowMs?: number;
  readonly allowLoopback?: boolean;
}

const DEFAULT_MULTICAST = '239.255.255.250';
const MAX_PACKET_BYTES = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAllowedLanIp(ip: string, allowLoopback: boolean): boolean {
  if (allowLoopback && (ip === '127.0.0.1' || ip === '::1')) return true;
  return isPrivateIpv4(ip);
}

/** Shared single-owner UDP LAN adapter implementing GoveeLanPort. */
export class GoveeUdpLanTransport implements GoveeLanPort {
  private readonly multicastAddress: string;
  private readonly discoveryPort: number;
  private readonly listenPort: number;
  private readonly controlPort: number;
  private readonly bindAddress: string;
  private readonly scanWindowMs: number;
  private readonly allowLoopback: boolean;
  private socket: Socket | null = null;
  private boundPort = 0;
  private readonly scanListeners = new Set<(ev: GoveeLanDiscoveryEvent) => void>();
  private readonly statusWaiters = new Map<string, (data: Record<string, unknown>) => void>();

  constructor(options: GoveeUdpLanOptions = {}) {
    this.multicastAddress = options.multicastAddress ?? DEFAULT_MULTICAST;
    this.discoveryPort = options.discoveryPort ?? 4001;
    this.listenPort = options.listenPort ?? 4002;
    this.controlPort = options.controlPort ?? 4003;
    this.bindAddress = options.bindAddress ?? '0.0.0.0';
    this.scanWindowMs = options.scanWindowMs ?? 750;
    this.allowLoopback = options.allowLoopback ?? false;
  }

  getBoundPort(): number {
    return this.boundPort;
  }

  async start(): Promise<void> {
    if (this.socket) return;
    const sock = createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (msg, rinfo) => this.handlePacket(msg, rinfo));
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(this.listenPort, this.bindAddress, () => {
        sock.off('error', reject);
        resolve();
      });
    });
    this.socket = sock;
    this.boundPort = sock.address().port;
  }

  async stop(): Promise<void> {
    const sock = this.socket;
    this.socket = null;
    this.boundPort = 0;
    this.scanListeners.clear();
    this.statusWaiters.clear();
    if (!sock) return;
    await new Promise<void>((resolve) => {
      sock.close(() => resolve());
    });
  }

  async scan(): Promise<readonly GoveeLanDiscoveryEvent[]> {
    await this.start();
    const sock = this.socket;
    if (!sock) return [];
    const seen = new Map<string, GoveeLanDiscoveryEvent>();
    const onEvent = (ev: GoveeLanDiscoveryEvent) => {
      seen.set(ev.device, ev);
    };
    this.scanListeners.add(onEvent);

    const payload = Buffer.from(
      JSON.stringify({ msg: { cmd: 'scan', data: { account_topic: 'reserve' } } }),
      'utf8',
    );
    try {
      await new Promise<void>((resolve, reject) => {
        sock.send(payload, this.discoveryPort, this.multicastAddress, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      await new Promise((resolve) => setTimeout(resolve, this.scanWindowMs));
    } finally {
      this.scanListeners.delete(onEvent);
    }
    return [...seen.values()];
  }

  async sendCommand(ip: string, payload: Record<string, unknown>): Promise<boolean> {
    if (!isAllowedLanIp(ip, this.allowLoopback)) {
      throw new Error(`govee_lan_blocked_non_local_ip:${ip}`);
    }
    await this.start();
    const sock = this.socket;
    if (!sock) return false;
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    if (buf.length > MAX_PACKET_BYTES) {
      throw new Error('govee_lan_payload_too_large');
    }
    await new Promise<void>((resolve, reject) => {
      sock.send(buf, this.controlPort, ip, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    return true;
  }

  async queryStatus(ip: string): Promise<Record<string, unknown> | undefined> {
    if (!isAllowedLanIp(ip, this.allowLoopback)) {
      throw new Error(`govee_lan_blocked_non_local_ip:${ip}`);
    }
    await this.start();
    return await new Promise<Record<string, unknown> | undefined>((resolve) => {
      const timer = setTimeout(() => {
        this.statusWaiters.delete(ip);
        resolve(undefined);
      }, this.scanWindowMs);
      this.statusWaiters.set(ip, (data) => {
        clearTimeout(timer);
        this.statusWaiters.delete(ip);
        resolve(data);
      });
      void this.sendCommand(ip, { msg: { cmd: 'devStatus', data: {} } }).catch(() => {
        clearTimeout(timer);
        this.statusWaiters.delete(ip);
        resolve(undefined);
      });
    });
  }

  private handlePacket(msg: Buffer, rinfo: RemoteInfo): void {
    if (msg.length === 0 || msg.length > MAX_PACKET_BYTES) return;
    if (!isAllowedLanIp(rinfo.address, this.allowLoopback)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(msg.toString('utf8')) as unknown;
    } catch {
      return;
    }
    if (!isRecord(parsed) || !isRecord(parsed.msg)) return;
    const cmd = parsed.msg.cmd;
    const data = parsed.msg.data;
    if (!isRecord(data)) return;

    if (cmd === 'scan' && typeof data.device === 'string' && typeof data.sku === 'string') {
      const ip =
        typeof data.ip === 'string' && isAllowedLanIp(data.ip, this.allowLoopback)
          ? data.ip
          : rinfo.address;
      const ev: GoveeLanDiscoveryEvent = {
        ip,
        device: data.device,
        sku: data.sku,
        ...(typeof data.bleVersionHard === 'string' ? { bleVersionHard: data.bleVersionHard } : {}),
        ...(typeof data.wifiVersionHard === 'string'
          ? { wifiVersionHard: data.wifiVersionHard }
          : {}),
      };
      for (const listener of this.scanListeners) listener(ev);
    } else if (cmd === 'devStatus') {
      const waiter = this.statusWaiters.get(rinfo.address);
      if (waiter) waiter(data);
    }
  }
}
