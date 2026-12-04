/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { DiscoveryAdvertisementInput, HausDevice, HausEndpoint } from '@haus/core';
import type {
  ExistingHomeMediaEntity,
  MediaDiscoveryObservation,
  MediaProtocolId,
} from '@haus/core/media';
import { LanProtocolProbe, listPrivateLanIpv4Interfaces } from '../commissioning/lan/probe.js';

export const MEDIA_MDNS_SERVICE_TYPES: readonly string[] = [
  '_googlecast._tcp.local.',
  '_airplay._tcp.local.',
  '_raop._tcp.local.',
  '_fcast._tcp.local.',
  '_haus-media._tcp.local.',
];

export const MEDIA_SSDP_TARGETS: readonly string[] = [
  'urn:schemas-upnp-org:device:MediaRenderer:1',
];

function readStr(obj: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function toStringRecord(obj: Record<string, unknown> | undefined): Record<string, string> {
  if (!obj) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function classifyAdvProtocol(adv: DiscoveryAdvertisementInput): MediaProtocolId | undefined {
  const details = adv.details as Record<string, unknown> | undefined;
  const serviceType = readStr(details, 'serviceType', 'st', 'usn')?.toLowerCase() ?? '';
  const hay = `${serviceType} ${adv.protocol} ${adv.name ?? ''}`.toLowerCase();
  if (hay.includes('_haus-media') || hay.includes('haus-audio') || hay.includes('haus_audio')) {
    return 'haus-native';
  }
  if (hay.includes('_googlecast') || hay.includes('googlecast')) return 'cast';
  if (hay.includes('_airplay') || hay.includes('_raop')) return 'airplay2';
  if (hay.includes('_fcast')) return 'fcast';
  if (hay.includes('mediarenderer') || hay.includes('avtransport') || hay.includes('dlna')) {
    return 'dlna';
  }
  return undefined;
}

function defaultPortForProtocol(protocol: MediaProtocolId): number {
  switch (protocol) {
    case 'cast':
      return 8009;
    case 'airplay2':
    case 'airplay1':
      return 7000;
    case 'fcast':
      return 46899;
    case 'haus-native':
      return 46900;
    default:
      return 0;
  }
}

export function mapLanAdvertisementToMediaObservation(
  adv: DiscoveryAdvertisementInput,
  observerHubId: string,
  now = Date.now(),
): MediaDiscoveryObservation | undefined {
  const protocol = classifyAdvProtocol(adv);
  if (!protocol) return undefined;
  const addresses = (adv.addresses ?? (adv.host ? [adv.host] : [])).filter(
    (ip) => typeof ip === 'string' && ip.trim().length > 0 && !ip.startsWith('127.'),
  );
  const host = addresses[0];
  if (!host) return undefined;

  const details = adv.details as Record<string, unknown> | undefined;
  const rawTxt =
    details && typeof details.rawTxt === 'object' && details.rawTxt
      ? toStringRecord(details.rawTxt as Record<string, unknown>)
      : toStringRecord(details);
  const castUuid = protocol === 'cast' ? readStr(details, 'id', 'cast_uuid') : undefined;
  const airplayDeviceId =
    protocol === 'airplay2' || protocol === 'airplay1'
      ? (readStr(details, 'deviceid', 'pk') ?? adv.mac)
      : undefined;
  const upnpUdn = protocol === 'dlna' ? readStr(details, 'udn', 'usn') : undefined;
  const hardwareMac =
    readStr(details, 'bs', 'deviceid', 'mac', 'macaddress') ?? adv.mac ?? undefined;
  const displayName = readStr(details, 'fn', 'friendlyName') ?? adv.name?.trim() ?? host;
  const model = readStr(details, 'md', 'model', 'am');
  const manufacturer =
    readStr(details, 'manufacturer') ?? (protocol === 'cast' ? 'Google' : undefined);
  const serviceType = readStr(details, 'serviceType', 'st');
  const port =
    typeof adv.port === 'number' && adv.port > 0 ? adv.port : defaultPortForProtocol(protocol);
  const endpointStableId =
    castUuid ??
    airplayDeviceId ??
    upnpUdn ??
    readStr(details, 'instanceFqdn') ??
    `${protocol}:${host}:${port}`;
  const ttlMs = Math.max(180_000, adv.ttlMs ?? 180_000);

  return {
    observationId: `hub:${observerHubId}:${protocol}:${endpointStableId}`,
    observerKind: 'hub',
    observerId: observerHubId,
    networkId: 'lan-default',
    protocol,
    ...(serviceType ? { serviceType } : {}),
    endpointStableId,
    displayName,
    host,
    addresses: [...new Set(addresses)],
    port,
    ...(manufacturer ? { manufacturer } : {}),
    ...(model ? { model } : {}),
    ...(castUuid ? { castUuid } : {}),
    ...(airplayDeviceId ? { airplayDeviceId } : {}),
    ...(upnpUdn ? { upnpUdn } : {}),
    ...(hardwareMac ? { hardwareMac } : {}),
    ...(Object.keys(rawTxt).length > 0 ? { txt: rawTxt } : {}),
    observedAt: now,
    ttlMs,
    expiresAt: now + ttlMs,
    reachable: true,
  };
}

export function extractHomeDeviceMediaRefs(
  device: HausDevice,
  mediaEndpoint?: HausEndpoint,
): Pick<
  ExistingHomeMediaEntity,
  | 'hausId'
  | 'platform'
  | 'castUuid'
  | 'airplayDeviceId'
  | 'upnpUdn'
  | 'hardwareMac'
  | 'serialNumber'
> {
  const hausId = device.address ?? mediaEndpoint?.address;
  let platform: string | undefined;
  let castUuid: string | undefined;
  let airplayDeviceId: string | undefined;
  let upnpUdn: string | undefined;
  let hardwareMac: string | undefined;

  for (const ref of mediaEndpoint?.sourceRefs ?? []) {
    const meta = (ref as { metadata?: Record<string, unknown> }).metadata;
    const p = typeof meta?.platform === 'string' ? meta.platform.toLowerCase() : undefined;
    if (p && !platform) platform = p;
    const ext =
      typeof ref.externalId === 'string' && ref.externalId.trim()
        ? ref.externalId.trim()
        : undefined;
    if (!ext) continue;
    if (p === 'cast' && !castUuid) castUuid = ext;
    else if ((p === 'apple_tv' || p === 'airplay') && !airplayDeviceId) {
      airplayDeviceId = ext;
      if (/^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i.test(ext)) hardwareMac = hardwareMac ?? ext;
    } else if ((p === 'dlna_dmr' || p === 'upnp') && !upnpUdn) {
      upnpUdn = ext;
    }
  }
  for (const ref of device.sourceRefs ?? []) {
    const inst = typeof ref.instanceId === 'string' ? ref.instanceId.toLowerCase() : '';
    if (
      !platform &&
      (inst === 'cast' || inst === 'apple_tv' || inst === 'sonos' || inst === 'dlna_dmr')
    ) {
      platform = inst;
    }
  }

  return {
    ...(hausId ? { hausId } : {}),
    ...(platform ? { platform } : {}),
    ...(castUuid ? { castUuid } : {}),
    ...(airplayDeviceId ? { airplayDeviceId } : {}),
    ...(upnpUdn ? { upnpUdn } : {}),
    ...(hardwareMac ? { hardwareMac } : {}),
    ...(device.serialNumber ? { serialNumber: device.serialNumber } : {}),
  };
}

export function resolveLanAdvertiseHost(targetHost: string): string {
  if (targetHost === '127.0.0.1' || targetHost === '::1' || targetHost === 'localhost') {
    return '127.0.0.1';
  }
  const envMdns = process.env.HAUS_MDNS_ADDRESS?.trim();
  if (envMdns && /^\d+\.\d+\.\d+\.\d+$/.test(envMdns) && !envMdns.startsWith('127.')) {
    return envMdns;
  }
  const lanIps = listPrivateLanIpv4Interfaces();
  if (lanIps.length > 0) {
    const targetPrefix3 = targetHost.split('.').slice(0, 3).join('.');
    const sameSlash24 = lanIps.find((ip) => ip.split('.').slice(0, 3).join('.') === targetPrefix3);
    if (sameSlash24) return sameSlash24;
    const targetPrefix2 = targetHost.split('.').slice(0, 2).join('.');
    const sameSlash16 = lanIps.find((ip) => ip.split('.').slice(0, 2).join('.') === targetPrefix2);
    if (sameSlash16) return sameSlash16;
    return lanIps[0]!;
  }
  const pub = process.env.HAUS_PUBLIC_URL?.trim();
  if (pub) {
    try {
      const host = new URL(pub).hostname;
      if (host && host !== '0.0.0.0') return host;
    } catch {
      // Ignore invalid URL
    }
  }
  return '127.0.0.1';
}

export class HubMediaLanScanner {
  private readonly probe: LanProtocolProbe;
  private scanTimer?: ReturnType<typeof setInterval>;
  private stopped = false;

  constructor(
    private readonly hubId: string,
    private readonly onObservation: (obs: MediaDiscoveryObservation) => void,
  ) {
    const allowed = new Set(MEDIA_MDNS_SERVICE_TYPES.map((s) => s.toLowerCase()));
    this.probe = new LanProtocolProbe({
      shouldFollowMdnsType: (type) => allowed.has(type.toLowerCase()),
      onAdvertisement: (adv) => {
        const obs = mapLanAdvertisementToMediaObservation(adv, this.hubId, Date.now());
        if (obs) this.onObservation(obs);
      },
    });
  }

  async start(): Promise<void> {
    if (this.stopped) return;
    await this.probe.startListeners().catch(() => undefined);
    void this.scanOnce(2_000).catch(() => undefined);
    this.scanTimer = setInterval(() => {
      void this.scanOnce(1_800).catch(() => undefined);
    }, 45_000);
    this.scanTimer.unref();
  }

  async scanOnce(timeoutMs = 1_800): Promise<void> {
    if (this.stopped) return;
    const found = await this.probe
      .scan({
        serviceTypes: MEDIA_MDNS_SERVICE_TYPES,
        ssdpTargets: MEDIA_SSDP_TARGETS,
        timeoutMs,
        includeNeighbors: false,
        resolveReverseDns: false,
      })
      .catch(() => []);
    const now = Date.now();
    for (const adv of found) {
      const obs = mapLanAdvertisementToMediaObservation(adv, this.hubId, now);
      if (obs) this.onObservation(obs);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.scanTimer) {
      clearInterval(this.scanTimer);
      this.scanTimer = undefined;
    }
    await this.probe.stop().catch(() => undefined);
  }
}

export function createProductionMediaLanScanner(
  hubId: string,
  onObservation: (obs: MediaDiscoveryObservation) => void,
): HubMediaLanScanner | undefined {
  if (process.env.VITEST || process.env.NODE_ENV === 'test') return undefined;
  const scanner = new HubMediaLanScanner(hubId, onObservation);
  void scanner.start().catch(() => undefined);
  return scanner;
}

export function collectHomeDeviceAliases(
  devices: readonly HausDevice[],
): ReadonlyMap<string, readonly string[]> {
  const map = new Map<string, string[]>();
  for (const dev of devices) {
    const aliases: string[] = [];
    if (dev.address) aliases.push(dev.address);
    for (const ep of dev.endpoints) {
      if (ep.address) aliases.push(ep.address);
      if (ep.id) aliases.push(ep.id);
    }
    if (aliases.length > 0) map.set(dev.id, aliases);
  }
  return map;
}

export async function ensureRouteDestinationsDiscovered(
  scanner: HubMediaLanScanner | undefined,
  destinationIds: readonly string[],
  listDevices: () => readonly import('@haus/core/media').PhysicalMediaDevice[],
  resolveAlias?: (rawId: string) => string | undefined,
): Promise<readonly import('@haus/core/media').PhysicalMediaDevice[]> {
  let devices = listDevices();
  if (!scanner) return devices;
  const needsScan = destinationIds.some((rawId) => {
    const resolved = resolveAlias?.(rawId);
    return !devices.some(
      (d) =>
        (d.id === rawId ||
          d.haDeviceId === rawId ||
          d.primaryEntityId === rawId ||
          `device:${d.haDeviceId}` === rawId ||
          (resolved !== undefined && (d.haDeviceId === resolved || d.id === resolved))) &&
        d.endpoints.length > 0,
    );
  });
  if (needsScan) {
    await scanner.scanOnce(1_800);
    devices = listDevices();
  }
  return devices;
}
