/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Isolated, protocol-level Virtual Device Lab for Fair HAUS vs Home Assistant Benchmarking (§24 / §59).
 *
 * Speaks pure wire protocols over localhost (never calls HAUS internal methods) so BOTH HAUS Hub
 * and Home Assistant can run against the exact same deterministic virtual device population:
 *   - Shelly Gen2 RPC switches (HTTP `/rpc/Switch.Set`, `/rpc/Switch.GetStatus`, `/rpc/Shelly.GetDeviceInfo`)
 *   - WLED lights (HTTP `/json/state`, `/json/info`)
 *   - Govee LAN lights (UDP JSON `devStatus`, `turn`, `brightness`)
 *   - MQTT 3.1.1 lightweight broker (TCP `CONNECT`, `SUBSCRIBE`, `PUBLISH`, `PINGREQ`)
 */

import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer,
} from 'node:net';

export type VirtualDeviceKind = 'shelly_gen2' | 'wled' | 'govee';

export interface VirtualDeviceDescriptor {
  readonly id: string;
  readonly kind: VirtualDeviceKind;
  readonly host: string;
  readonly port: number;
  readonly path?: string;
}

export interface VirtualDeviceState {
  on: boolean;
  brightness: number;
  commandsReceived: number;
  pollsReceived: number;
}

export class VirtualDeviceLab {
  private readonly httpServers: HttpServer[] = [];
  private readonly udpSockets: UdpSocket[] = [];
  private mqttBroker?: TcpServer;
  private mqttPort = 0;
  public readonly descriptors: VirtualDeviceDescriptor[] = [];
  public readonly states = new Map<string, VirtualDeviceState>();

  async start(counts: {
    readonly shelly: number;
    readonly wled: number;
    readonly govee: number;
  }): Promise<void> {
    // Share multiplexed HTTP server per device kind using URL path segments or dedicated sockets
    // (dedicated ephemeral sockets for small counts; multiplexed HTTP server for large populations to stay within ulimit).
    const httpSrv = createHttpServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const devId = url.searchParams.get('dev') ?? 'shelly-0';
        const st = this.states.get(devId);
        let reply = '{"ok":true}';
        if (url.pathname === '/rpc/Switch.Set' && st) {
          const prev = st.on;
          st.on = rawBody.includes('"on":true');
          st.commandsReceived += 1;
          reply = JSON.stringify({ was_on: prev });
        } else if (url.pathname === '/rpc/Switch.GetStatus' && st) {
          st.pollsReceived += 1;
          reply = JSON.stringify({ id: 0, output: st.on });
        } else if (url.pathname === '/rpc/Shelly.GetDeviceInfo') {
          reply = JSON.stringify({ id: devId, mac: 'AABBCCDDEEFF' });
        } else if (url.pathname === '/json/state' && st) {
          if (req.method === 'POST') {
            st.on = rawBody.includes('"on":true');
            const m = /"bri":(\d+)/.exec(rawBody);
            if (m?.[1]) st.brightness = Number(m[1]);
            st.commandsReceived += 1;
          } else {
            st.pollsReceived += 1;
          }
          reply = JSON.stringify({ on: st.on, bri: st.brightness });
        } else if (url.pathname === '/json/info') {
          reply = JSON.stringify({ mac: '112233445566', name: devId });
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(reply)),
        });
        res.end(reply);
      });
    });
    await new Promise<void>((r) => httpSrv.listen(0, '127.0.0.1', () => r()));
    this.httpServers.push(httpSrv);
    const httpPort = (httpSrv.address() as AddressInfo).port;

    for (let i = 0; i < counts.shelly; i += 1) {
      const id = `shelly-${i}`;
      this.states.set(id, { on: false, brightness: 100, commandsReceived: 0, pollsReceived: 0 });
      this.descriptors.push({
        id,
        kind: 'shelly_gen2',
        host: '127.0.0.1',
        port: httpPort,
        path: `?dev=${id}`,
      });
    }
    for (let i = 0; i < counts.wled; i += 1) {
      const id = `wled-${i}`;
      this.states.set(id, { on: false, brightness: 128, commandsReceived: 0, pollsReceived: 0 });
      this.descriptors.push({
        id,
        kind: 'wled',
        host: '127.0.0.1',
        port: httpPort,
        path: `?dev=${id}`,
      });
    }

    if (counts.govee > 0) {
      const udp = createSocket('udp4');
      udp.on('message', (msg, rinfo) => {
        const text = msg.toString('utf8');
        const st = this.states.get('govee-0');
        if (!st) return;
        if (text.includes('"devStatus"')) {
          st.pollsReceived += 1;
          const resp = JSON.stringify({
            msg: {
              cmd: 'devStatus',
              data: {
                onOff: st.on ? 1 : 0,
                brightness: st.brightness,
                color: { r: 255, g: 255, b: 255 },
                colorTemInKelvin: 4000,
              },
            },
          });
          udp.send(resp, rinfo.port, rinfo.address);
        } else if (text.includes('"turn"')) {
          st.on = text.includes('"value":1');
          st.commandsReceived += 1;
        }
      });
      await new Promise<void>((r) => udp.bind(0, '127.0.0.1', () => r()));
      this.udpSockets.push(udp);
      const udpPort = udp.address().port;
      for (let i = 0; i < counts.govee; i += 1) {
        const id = `govee-${i}`;
        this.states.set(id, { on: false, brightness: 100, commandsReceived: 0, pollsReceived: 0 });
        this.descriptors.push({ id, kind: 'govee', host: '127.0.0.1', port: udpPort });
      }
    }

    // Minimal MQTT 3.1.1 loopback broker acknowledging CONNECT/PINGREQ/SUBSCRIBE.
    this.mqttBroker = createTcpServer((sock) => {
      sock.on('data', (buf) => {
        if (buf.length < 2) return;
        const type = buf[0]! >> 4;
        if (type === 1)
          sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00])); // CONNACK
        else if (type === 8 && buf.length >= 4)
          sock.write(Buffer.from([0x90, 0x03, buf[2]!, buf[3]!, 0x00])); // SUBACK
        else if (type === 12) sock.write(Buffer.from([0xd0, 0x00])); // PINGRESP
      });
    });
    await new Promise<void>((r) => this.mqttBroker!.listen(0, '127.0.0.1', () => r()));
    this.mqttPort = (this.mqttBroker.address() as AddressInfo).port;
  }

  get mqttBrokerPort(): number {
    return this.mqttPort;
  }

  async stop(): Promise<void> {
    await Promise.all([
      ...this.httpServers.map((s) => new Promise<void>((r) => s.close(() => r()))),
      ...this.udpSockets.map((s) => new Promise<void>((r) => s.close(() => r()))),
      this.mqttBroker
        ? new Promise<void>((r) => this.mqttBroker!.close(() => r()))
        : Promise.resolve(),
    ]);
  }
}
