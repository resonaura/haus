/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { evaluateMediaUrlTrust, type MediaNetworkTrustPolicy } from '@haus/core/media';
import { AV_TRANSPORT_SCPD_XML, RENDERING_CONTROL_SCPD_XML } from './dlna-scpd.js';
import {
  safeFetchMediaResponse,
  startSafeMediaUrlPlayback,
  type DecodedMediaStreamHandle,
} from './network-guard.js';

export * from './dlna-transport.js';

const MAX_SOAP_XML_BYTES = 64 * 1024;
const AV_TRANSPORT_URN = 'urn:schemas-upnp-org:service:AVTransport:1';
const RENDERING_CONTROL_URN = 'urn:schemas-upnp-org:service:RenderingControl:1';

export function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * Rejects XXE (`<!DOCTYPE`, `<!ENTITY`), external DTDs, and oversized SOAP/DIDL payloads.
 */
export function assertSafeUpnpXml(xml: string): void {
  if (Buffer.byteLength(xml, 'utf8') > MAX_SOAP_XML_BYTES) {
    throw new Error('upnp_xml_too_large');
  }
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error('upnp_xxe_rejected');
  }
}

export function extractXmlElementValue(xml: string, tagName: string): string | undefined {
  assertSafeUpnpXml(xml);
  const re = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`,
    'i',
  );
  const match = re.exec(xml);
  if (!match?.[1]) return undefined;
  return match[1]
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&')
    .trim();
}

export interface DlnaTrackMetadata {
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
  readonly artworkUrl?: string;
  readonly mimeType: string;
  readonly streamUrl: string;
}

export function buildDidlLiteMetadata(track: DlnaTrackMetadata): string {
  const safeStream = escapeXml(track.streamUrl);
  const safeMime = escapeXml(track.mimeType);
  const protocolInfo = `http-get:*:${safeMime}:DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000`;
  return [
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">',
    '<item id="haus-0" parentID="-1" restricted="1">',
    `<dc:title>${escapeXml(track.title)}</dc:title>`,
    track.artist ? `<upnp:artist>${escapeXml(track.artist)}</upnp:artist>` : '',
    track.album ? `<upnp:album>${escapeXml(track.album)}</upnp:album>` : '',
    track.artworkUrl ? `<upnp:albumArtURI>${escapeXml(track.artworkUrl)}</upnp:albumArtURI>` : '',
    '<upnp:class>object.item.audioItem.musicTrack</upnp:class>',
    `<res protocolInfo="${protocolInfo}">${safeStream}</res>`,
    '</item>',
    '</DIDL-Lite>',
  ]
    .filter(Boolean)
    .join('');
}

export function buildSoapEnvelope(serviceUrn: string, action: string, argsXml: string): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">',
    '<s:Body>',
    `<u:${action} xmlns:u="${serviceUrn}">`,
    argsXml,
    `</u:${action}>`,
    '</s:Body>',
    '</s:Envelope>',
  ].join('');
}

/**
 * Builds a streaming WAV RIFF header (`0xFFFFFFFF` indefinite live length) for universal DLNA live PCM streaming.
 */
export function buildLiveWavHeader(
  sampleRate: number,
  channels: number,
  bitsPerSample: 16 | 24 = 16,
): Buffer {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(0xffffffff, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(0xffffffff, 40);
  return header;
}

/**
 * DLNA / UPnP AV Control Point client with private-LAN SSRF protection.
 */
export class DlnaControlPointClient {
  private readonly trustPolicy: MediaNetworkTrustPolicy;

  constructor(
    private readonly controlUrls: {
      readonly avTransportUrl: string;
      readonly renderingControlUrl?: string;
    },
    private readonly fetchImpl: typeof fetch = fetch,
    trustPolicy?: MediaNetworkTrustPolicy,
  ) {
    this.trustPolicy = trustPolicy ?? {
      allowPrivateLan: true,
      allowLoopback: true,
      allowLinkLocal: false,
      allowHttpsPublic: false,
    };
    this.validateControlUrl(controlUrls.avTransportUrl);
    if (controlUrls.renderingControlUrl) {
      this.validateControlUrl(controlUrls.renderingControlUrl);
    }
  }

  private validateControlUrl(raw: string): URL {
    const check = evaluateMediaUrlTrust(raw, this.trustPolicy);
    if (!check.allowed || !check.url) {
      throw new Error(`dlna_ssrf_blocked:${check.reason}`);
    }
    if (check.url.protocol !== 'http:') throw new Error('dlna_control_must_be_http');
    return check.url;
  }

  private async invokeSoap(
    url: string,
    serviceUrn: string,
    action: string,
    argsXml: string,
  ): Promise<string> {
    const res = await safeFetchMediaResponse(url, {
      method: 'POST',
      policy: this.trustPolicy,
      maxRedirects: 0,
      timeoutMs: 5_000,
      fetchImpl: this.fetchImpl,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPAction: `"${serviceUrn}#${action}"`,
      },
      body: buildSoapEnvelope(serviceUrn, action, argsXml),
    });
    const text = await res.text();
    assertSafeUpnpXml(text);
    if (!res.ok) {
      throw new Error(`dlna_soap_failed:${action}:${res.status}`);
    }
    return text;
  }

  async setAvTransportUri(track: DlnaTrackMetadata): Promise<void> {
    const didl = buildDidlLiteMetadata(track);
    await this.invokeSoap(
      this.controlUrls.avTransportUrl,
      AV_TRANSPORT_URN,
      'SetAVTransportURI',
      `<InstanceID>0</InstanceID><CurrentURI>${escapeXml(track.streamUrl)}</CurrentURI><CurrentURIMetaData>${escapeXml(didl)}</CurrentURIMetaData>`,
    );
  }

  async play(): Promise<void> {
    await this.invokeSoap(
      this.controlUrls.avTransportUrl,
      AV_TRANSPORT_URN,
      'Play',
      '<InstanceID>0</InstanceID><Speed>1</Speed>',
    );
  }

  async pause(): Promise<void> {
    await this.invokeSoap(
      this.controlUrls.avTransportUrl,
      AV_TRANSPORT_URN,
      'Pause',
      '<InstanceID>0</InstanceID>',
    );
  }

  async stop(): Promise<void> {
    await this.invokeSoap(
      this.controlUrls.avTransportUrl,
      AV_TRANSPORT_URN,
      'Stop',
      '<InstanceID>0</InstanceID>',
    );
  }

  async setVolume(volumePct: number): Promise<void> {
    if (!this.controlUrls.renderingControlUrl) return;
    const clamped = Math.round(Math.max(0, Math.min(100, volumePct)));
    await this.invokeSoap(
      this.controlUrls.renderingControlUrl,
      RENDERING_CONTROL_URN,
      'SetVolume',
      `<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>${clamped}</DesiredVolume>`,
    );
  }
}

/**
 * Hardened UPnP `MediaRenderer:1` HTTP description & SOAP receiver for Haus Hubs.
 */
export class DlnaMediaRendererServer {
  private server?: Server;
  private currentUri = '';
  private transportState: 'STOPPED' | 'PLAYING' | 'PAUSED_PLAYBACK' = 'STOPPED';
  private volumePct = 50;
  private muted = false;
  private activeDecoder?: DecodedMediaStreamHandle;

  constructor(
    private readonly options: {
      readonly udn: string;
      readonly friendlyName: string;
      readonly host?: string;
      readonly port?: number;
      readonly outputChannels?: number;
      readonly trustPolicy?: MediaNetworkTrustPolicy;
      readonly onSetUri?: (uri: string, title?: string) => void;
      readonly onTransportChange?: (state: 'STOPPED' | 'PLAYING' | 'PAUSED_PLAYBACK') => void;
      readonly onVolumeChange?: (volumePct: number, muted: boolean) => void;
      readonly onDecodedAudioFrame?: (
        samples: Float32Array,
        frames: number,
        sampleRate: number,
        channels: number,
      ) => void;
      readonly onPlaybackError?: (error: Error) => void;
    },
  ) {}

  async start(): Promise<{
    readonly host: string;
    readonly port: number;
    readonly descriptionUrl: string;
  }> {
    const host = this.options.host ?? '127.0.0.1';
    const port = this.options.port ?? 0;

    return new Promise((resolve, reject) => {
      const srv = createServer((req, res) => {
        void this.handleRequest(req, res).catch(() => {
          if (!res.headersSent) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
          }
          res.end('Bad Request');
        });
      });
      srv.once('error', reject);
      srv.listen(port, host, () => {
        this.server = srv;
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('invalid_dlna_bind'));
          return;
        }
        resolve({
          host: addr.address,
          port: addr.port,
          descriptionUrl: `http://${addr.address}:${addr.port}/device.xml`,
        });
      });
    });
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > MAX_SOAP_XML_BYTES) throw new Error('upnp_xml_too_large');
      chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8');
    assertSafeUpnpXml(text);
    return text;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/device.xml') {
      const xml = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<root xmlns="urn:schemas-upnp-org:device-1-0">',
        '<specVersion><major>1</major><minor>0</minor></specVersion>',
        '<device>',
        '<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>',
        `<friendlyName>${escapeXml(this.options.friendlyName)}</friendlyName>`,
        '<manufacturer>Haus</manufacturer>',
        '<modelName>Haus Universal Media Receiver</modelName>',
        `<UDN>uuid:${escapeXml(this.options.udn.replace(/^uuid:/, ''))}</UDN>`,
        '<serviceList>',
        `<service><serviceType>${AV_TRANSPORT_URN}</serviceType><serviceId>urn:upnp-org:serviceId:AVTransport</serviceId><controlURL>/upnp/control/AVTransport</controlURL><SCPDURL>/avtransport.xml</SCPDURL><eventSubURL>/upnp/event/AVTransport</eventSubURL></service>`,
        `<service><serviceType>${RENDERING_CONTROL_URN}</serviceType><serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId><controlURL>/upnp/control/RenderingControl</controlURL><SCPDURL>/rendering.xml</SCPDURL><eventSubURL>/upnp/event/RenderingControl</eventSubURL></service>`,
        '</serviceList>',
        '</device>',
        '</root>',
      ].join('');
      res.writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"' });
      res.end(xml);
      return;
    }

    if (req.method === 'GET' && req.url === '/avtransport.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"' });
      res.end(AV_TRANSPORT_SCPD_XML);
      return;
    }

    if (req.method === 'GET' && req.url === '/rendering.xml') {
      res.writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"' });
      res.end(RENDERING_CONTROL_SCPD_XML);
      return;
    }

    if (req.method === 'POST' && req.url === '/upnp/control/AVTransport') {
      const soapAction = String(req.headers.soapaction ?? '');
      const xml = await this.readBody(req);
      let replyBody = '';
      let actionName = 'Play';

      if (soapAction.includes('SetAVTransportURI')) {
        actionName = 'SetAVTransportURI';
        const uri = extractXmlElementValue(xml, 'CurrentURI') ?? '';
        const policy: MediaNetworkTrustPolicy = this.options.trustPolicy ?? {
          allowPrivateLan: true,
          allowLoopback: true,
          allowLinkLocal: false,
          allowHttpsPublic: false,
        };
        const check = evaluateMediaUrlTrust(uri, policy);
        if (!check.allowed) {
          throw new Error(`unsafe_dlna_media_uri:${check.reason}`);
        }
        const meta = extractXmlElementValue(xml, 'CurrentURIMetaData');
        const title = meta ? extractXmlElementValue(meta, 'title') : undefined;
        await this.activeDecoder?.stop().catch(() => undefined);
        this.activeDecoder = undefined;
        this.currentUri = uri;
        this.options.onSetUri?.(this.currentUri, title);
      } else if (soapAction.includes('Play')) {
        actionName = 'Play';
        this.transportState = 'PLAYING';
        this.options.onTransportChange?.(this.transportState);
        if (this.currentUri && this.options.onDecodedAudioFrame) {
          await this.activeDecoder?.stop().catch(() => undefined);
          this.activeDecoder = startSafeMediaUrlPlayback({
            url: this.currentUri,
            channels: this.options.outputChannels ?? 2,
            policy: this.options.trustPolicy ?? {
              allowPrivateLan: true,
              allowLoopback: true,
              allowLinkLocal: false,
              allowHttpsPublic: false,
            },
            onPcmFrame: this.options.onDecodedAudioFrame,
            onError: (err) => {
              this.transportState = 'STOPPED';
              this.options.onTransportChange?.('STOPPED');
              this.options.onPlaybackError?.(err);
            },
          });
        }
      } else if (soapAction.includes('Pause')) {
        actionName = 'Pause';
        await this.activeDecoder?.stop().catch(() => undefined);
        this.activeDecoder = undefined;
        this.transportState = 'PAUSED_PLAYBACK';
        this.options.onTransportChange?.(this.transportState);
      } else if (soapAction.includes('Stop')) {
        actionName = 'Stop';
        await this.activeDecoder?.stop().catch(() => undefined);
        this.activeDecoder = undefined;
        this.transportState = 'STOPPED';
        this.options.onTransportChange?.(this.transportState);
      } else if (soapAction.includes('GetTransportInfo')) {
        actionName = 'GetTransportInfo';
        replyBody = `<CurrentTransportState>${this.transportState}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus><CurrentSpeed>1</CurrentSpeed>`;
      } else if (soapAction.includes('GetPositionInfo')) {
        actionName = 'GetPositionInfo';
        replyBody = `<Track>1</Track><TrackDuration>00:00:00</TrackDuration><TrackMetaData></TrackMetaData><TrackURI>${escapeXml(this.currentUri)}</TrackURI><RelTime>00:00:00</RelTime><AbsTime>00:00:00</AbsTime><RelCount>0</RelCount><AbsCount>0</AbsCount>`;
      }

      const envelope = buildSoapEnvelope(AV_TRANSPORT_URN, `${actionName}Response`, replyBody);
      res.writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"' });
      res.end(envelope);
      return;
    }

    if (req.method === 'POST' && req.url === '/upnp/control/RenderingControl') {
      const soapAction = String(req.headers.soapaction ?? '');
      const xml = await this.readBody(req);
      let replyBody = '';
      let actionName = 'GetVolume';

      if (soapAction.includes('SetVolume')) {
        actionName = 'SetVolume';
        const desired = Number(extractXmlElementValue(xml, 'DesiredVolume') ?? this.volumePct);
        if (Number.isFinite(desired)) {
          this.volumePct = Math.round(Math.max(0, Math.min(100, desired)));
          this.options.onVolumeChange?.(this.volumePct, this.muted);
        }
      } else if (soapAction.includes('SetMute')) {
        actionName = 'SetMute';
        const rawMute = extractXmlElementValue(xml, 'DesiredMute') ?? '0';
        this.muted = rawMute === '1' || rawMute.toLowerCase() === 'true';
        this.options.onVolumeChange?.(this.volumePct, this.muted);
      } else if (soapAction.includes('GetMute')) {
        actionName = 'GetMute';
        replyBody = `<CurrentMute>${this.muted ? '1' : '0'}</CurrentMute>`;
      } else {
        replyBody = `<CurrentVolume>${this.volumePct}</CurrentVolume>`;
      }

      const envelope = buildSoapEnvelope(RENDERING_CONTROL_URN, `${actionName}Response`, replyBody);
      res.writeHead(200, { 'Content-Type': 'text/xml; charset="utf-8"' });
      res.end(envelope);
      return;
    }

    res.writeHead(404);
    res.end();
  }

  async stop(): Promise<void> {
    await this.activeDecoder?.stop().catch(() => undefined);
    this.activeDecoder = undefined;
    if (!this.server) return;
    const srv = this.server;
    this.server = undefined;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}
