/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { evaluateMediaUrlTrust, type MediaNetworkTrustPolicy } from '@haus/core/media';
import {
  assertSafeUpnpXml,
  buildDidlLiteMetadata,
  buildLiveWavHeader,
  buildSoapEnvelope,
  extractXmlElementValue,
  type DlnaTrackMetadata,
} from './dlna.js';
import { safeFetchMediaResponse } from './network-guard.js';

const SSDP_MULTICAST_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const MAX_PRECONNECT_BUFFER_BYTES = 48 * 1024;

/**
 * Live HTTP `/live/<streamId>.wav` PCM16 WAV stream server for DLNA, Cast, and FCast sinks.
 * Buffers up to 48 KB (~250 ms at 48k stereo) while waiting for initial HTTP GET,
 * and drops frames for stalled consumers (> 96 KB queued) to bound latency and memory.
 */
export class DlnaLiveStreamServer {
  private server?: Server;
  private readonly streamClients = new Map<string, Set<ServerResponse>>();
  private readonly preconnectBuffers = new Map<string, Buffer[]>();
  private readonly preconnectBytes = new Map<string, number>();
  private readonly endedStreams = new Set<string>();
  private boundHost = '127.0.0.1';
  private boundPort = 0;

  constructor(
    private readonly sampleRate = 48_000,
    private readonly channels = 2,
  ) {}

  async start(port = 0, host = '127.0.0.1'): Promise<{ host: string; port: number }> {
    if (this.server) await this.stop();
    return new Promise((resolve, reject) => {
      const srv = createServer((req: IncomingMessage, res: ServerResponse) => {
        const match = /^\/live\/([a-zA-Z0-9._-]+)\.wav$/.exec(req.url ?? '');
        if ((req.method !== 'GET' && req.method !== 'HEAD') || !match?.[1]) {
          res.writeHead(404);
          res.end();
          return;
        }
        const streamId = match[1];
        res.writeHead(200, {
          'Content-Type': 'audio/wav',
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'no-cache, no-store',
          'Transfer-Encoding': 'chunked',
          'transferMode.dlna.org': 'Streaming',
          'contentFeatures.dlna.org':
            'DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        res.write(buildLiveWavHeader(this.sampleRate, this.channels, 16));

        const queued = this.preconnectBuffers.get(streamId);
        if (queued && queued.length > 0) {
          for (const chunk of queued) {
            if (!res.destroyed) res.write(chunk);
          }
        }

        if (this.endedStreams.has(streamId)) {
          res.end();
          return;
        }

        const set = this.streamClients.get(streamId) ?? new Set<ServerResponse>();
        set.add(res);
        this.streamClients.set(streamId, set);

        const cleanup = () => {
          set.delete(res);
          if (set.size === 0) this.streamClients.delete(streamId);
        };
        res.on('close', cleanup);
        res.on('error', cleanup);
      });

      srv.once('error', reject);
      srv.listen(port, host, () => {
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('invalid_dlna_live_bind'));
          return;
        }
        this.server = srv;
        this.boundHost = addr.address;
        this.boundPort = addr.port;
        resolve({ host: addr.address, port: addr.port });
      });
    });
  }

  streamUrl(streamId: string, advertiseHost?: string): string {
    const host = advertiseHost && advertiseHost !== '0.0.0.0' ? advertiseHost : this.boundHost;
    return `http://${host}:${this.boundPort}/live/${encodeURIComponent(streamId)}.wav`;
  }

  hasConnectedClients(streamId: string): boolean {
    return (this.streamClients.get(streamId)?.size ?? 0) > 0;
  }

  pushFloat32Interleaved(streamId: string, samples: Float32Array): number {
    this.endedStreams.delete(streamId);
    const pcm16 = Buffer.allocUnsafe(samples.length * 2);
    for (let i = 0; i < samples.length; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
      pcm16.writeInt16LE(Math.round(clamped * 32767), i * 2);
    }

    const clients = this.streamClients.get(streamId);
    if (!clients || clients.size === 0) {
      const bufList = this.preconnectBuffers.get(streamId) ?? [];
      let total = this.preconnectBytes.get(streamId) ?? 0;
      bufList.push(pcm16);
      total += pcm16.byteLength;
      while (total > MAX_PRECONNECT_BUFFER_BYTES && bufList.length > 1) {
        const dropped = bufList.shift();
        total -= dropped?.byteLength ?? 0;
      }
      this.preconnectBuffers.set(streamId, bufList);
      this.preconnectBytes.set(streamId, total);
      return 0;
    }

    // Once active clients connect, stop retaining stale preconnect audio
    this.preconnectBuffers.delete(streamId);
    this.preconnectBytes.delete(streamId);

    let delivered = 0;
    for (const res of clients) {
      if (res.destroyed || res.writableLength > 96 * 1024) continue;
      res.write(pcm16);
      delivered++;
    }
    return delivered;
  }

  endStream(streamId: string): void {
    this.endedStreams.add(streamId);
    const clients = this.streamClients.get(streamId);
    if (clients && clients.size > 0) {
      for (const res of clients) {
        if (!res.destroyed) res.end();
      }
      this.streamClients.delete(streamId);
      this.preconnectBuffers.delete(streamId);
      this.preconnectBytes.delete(streamId);
    }
  }

  async stop(): Promise<void> {
    for (const clients of this.streamClients.values()) {
      for (const res of clients) res.destroy();
    }
    this.streamClients.clear();
    this.preconnectBuffers.clear();
    this.preconnectBytes.clear();
    this.endedStreams.clear();
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

/**
 * SSDP UDP multicast responder & NOTIFY broadcaster for DLNA MediaRenderer discovery.
 */
export class DlnaSsdpResponder {
  private socket?: UdpSocket;

  constructor(
    private readonly options: {
      readonly udn: string;
      readonly locationUrl: string;
      readonly serverBanner?: string;
    },
  ) {}

  async start(bindAddress = '0.0.0.0'): Promise<void> {
    if (this.socket) await this.stop();
    const sock = createSocket({ type: 'udp4', reuseAddr: true });
    await new Promise<void>((resolve, reject) => {
      sock.once('error', reject);
      sock.bind(SSDP_PORT, bindAddress, () => {
        try {
          sock.addMembership(SSDP_MULTICAST_ADDR);
        } catch {
          // Multicast join may fail in isolated containers; unicast replies still work.
        }
        resolve();
      });
    });

    sock.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      if (!text.startsWith('M-SEARCH')) return;
      const st = (/ST:\s*([^\r\n]+)/i.exec(text)?.[1] ?? '').trim();
      if (
        st === 'ssdp:all' ||
        st === 'upnp:rootdevice' ||
        st === 'urn:schemas-upnp-org:device:MediaRenderer:1' ||
        st === 'urn:schemas-upnp-org:service:AVTransport:1'
      ) {
        const cleanUdn = this.options.udn.replace(/^uuid:/, '');
        const reply = [
          'HTTP/1.1 200 OK',
          'CACHE-CONTROL: max-age=1800',
          `DATE: ${new Date().toUTCString()}`,
          'EXT:',
          `LOCATION: ${this.options.locationUrl}`,
          `SERVER: ${this.options.serverBanner ?? 'Haus/1.0 UPnP/1.0 DLNADOC/1.50'}`,
          `ST: ${st}`,
          `USN: uuid:${cleanUdn}::urn:schemas-upnp-org:device:MediaRenderer:1`,
          '',
          '',
        ].join('\r\n');
        sock.send(Buffer.from(reply, 'utf8'), rinfo.port, rinfo.address);
      }
    });

    this.socket = sock;
    this.sendNotify('ssdp:alive');
  }

  sendNotify(nts: 'ssdp:alive' | 'ssdp:byebye'): void {
    if (!this.socket) return;
    const cleanUdn = this.options.udn.replace(/^uuid:/, '');
    const msg = [
      'NOTIFY * HTTP/1.1',
      `HOST: ${SSDP_MULTICAST_ADDR}:${SSDP_PORT}`,
      'CACHE-CONTROL: max-age=1800',
      `LOCATION: ${this.options.locationUrl}`,
      'NT: urn:schemas-upnp-org:device:MediaRenderer:1',
      `NTS: ${nts}`,
      `SERVER: ${this.options.serverBanner ?? 'Haus/1.0 UPnP/1.0 DLNADOC/1.50'}`,
      `USN: uuid:${cleanUdn}::urn:schemas-upnp-org:device:MediaRenderer:1`,
      '',
      '',
    ].join('\r\n');
    try {
      this.socket.send(Buffer.from(msg, 'utf8'), SSDP_PORT, SSDP_MULTICAST_ADDR);
    } catch {
      // Ignore send failure when network interface goes down
    }
  }

  async stop(): Promise<void> {
    if (!this.socket) return;
    this.sendNotify('ssdp:byebye');
    const sock = this.socket;
    this.socket = undefined;
    await new Promise<void>((resolve) => sock.close(() => resolve()));
  }
}

/**
 * UPnP/DLNA SOAP Control Client for verified local LAN/loopback MediaRenderers.
 */
export class DlnaControllerClient {
  private readonly trustPolicy: MediaNetworkTrustPolicy;

  constructor(
    private readonly avTransportUrl: string,
    private readonly renderingControlUrl?: string,
    trustPolicy?: MediaNetworkTrustPolicy,
  ) {
    this.trustPolicy = trustPolicy ?? {
      allowPrivateLan: true,
      allowLoopback: true,
      allowLinkLocal: false,
      allowHttpsPublic: false,
    };
    const check = evaluateMediaUrlTrust(avTransportUrl, this.trustPolicy);
    if (!check.allowed) {
      throw new Error(`dlna_target_denied:${check.reason}`);
    }
  }

  private async soap(
    url: string,
    serviceUrn: string,
    action: string,
    argsXml: string,
  ): Promise<string> {
    const envelope = buildSoapEnvelope(serviceUrn, action, argsXml);
    const res = await safeFetchMediaResponse(url, {
      method: 'POST',
      policy: this.trustPolicy,
      maxRedirects: 0,
      timeoutMs: 5_000,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPAction: `"${serviceUrn}#${action}"`,
      },
      body: envelope,
    });
    const text = await res.text();
    assertSafeUpnpXml(text);
    if (!res.ok) throw new Error(`dlna_soap_http_${res.status}`);
    return text;
  }

  async setAvTransportUri(track: DlnaTrackMetadata): Promise<void> {
    const didl = buildDidlLiteMetadata(track);
    await this.soap(
      this.avTransportUrl,
      'urn:schemas-upnp-org:service:AVTransport:1',
      'SetAVTransportURI',
      `<InstanceID>0</InstanceID><CurrentURI>${track.streamUrl}</CurrentURI><CurrentURIMetaData>${didl.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</CurrentURIMetaData>`,
    );
  }

  async play(): Promise<void> {
    await this.soap(
      this.avTransportUrl,
      'urn:schemas-upnp-org:service:AVTransport:1',
      'Play',
      '<InstanceID>0</InstanceID><Speed>1</Speed>',
    );
  }

  async stop(): Promise<void> {
    await this.soap(
      this.avTransportUrl,
      'urn:schemas-upnp-org:service:AVTransport:1',
      'Stop',
      '<InstanceID>0</InstanceID>',
    );
  }

  async setVolume(volumePct: number): Promise<void> {
    if (!this.renderingControlUrl) throw new Error('dlna_rendering_control_url_missing');
    const v = Math.round(Math.max(0, Math.min(100, volumePct)));
    await this.soap(
      this.renderingControlUrl,
      'urn:schemas-upnp-org:service:RenderingControl:1',
      'SetVolume',
      `<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>${v}</DesiredVolume>`,
    );
  }

  async getTransportState(): Promise<string> {
    const xml = await this.soap(
      this.avTransportUrl,
      'urn:schemas-upnp-org:service:AVTransport:1',
      'GetTransportInfo',
      '<InstanceID>0</InstanceID>',
    );
    return extractXmlElementValue(xml, 'CurrentTransportState') ?? 'UNKNOWN';
  }

  async getPositionInfo(): Promise<{ readonly relTimeSec?: number; readonly rawRelTime?: string }> {
    const xml = await this.soap(
      this.avTransportUrl,
      'urn:schemas-upnp-org:service:AVTransport:1',
      'GetPositionInfo',
      '<InstanceID>0</InstanceID>',
    );
    const rawRelTime = extractXmlElementValue(xml, 'RelTime');
    if (!rawRelTime) return {};
    const m = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(rawRelTime.trim());
    if (!m) return { rawRelTime };
    const relTimeSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    return Number.isFinite(relTimeSec) ? { relTimeSec, rawRelTime } : { rawRelTime };
  }
}
