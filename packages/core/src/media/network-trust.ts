/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

export type MediaRouteExecutionStatus =
  | 'requested'
  | 'authorizing'
  | 'connecting'
  | 'negotiating'
  | 'buffering'
  | 'transmitting'
  | 'playing'
  | 'reconnecting'
  | 'degraded'
  | 'interrupted'
  | 'failed'
  | 'stopped';

export interface MediaMeterChannelLevel {
  readonly peak: number;
  readonly rms: number;
}

export interface MediaMeterTelemetryEvent {
  readonly routeId: string;
  readonly timestampMs: number;
  readonly active: boolean;
  readonly channels: readonly MediaMeterChannelLevel[];
  readonly peakDbfs: number;
  readonly rmsDbfs: number;
  readonly driftPpm?: number;
  readonly underruns?: number;
}

export type IpAddressClass =
  | 'cloud-metadata'
  | 'loopback'
  | 'link-local'
  | 'private-lan'
  | 'unspecified'
  | 'multicast'
  | 'public'
  | 'hostname';

export interface MediaNetworkTrustPolicy {
  readonly allowLoopback?: boolean;
  readonly allowPrivateLan?: boolean;
  readonly allowLinkLocal?: boolean;
  readonly allowHttpsPublic?: boolean;
  readonly allowedHostnamesOrIps?: readonly string[];
  readonly allowAdminPorts?: boolean;
}

export interface MediaTargetValidationResult {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly normalizedHost?: string;
  readonly port?: number;
  readonly ipClass?: IpAddressClass;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const BLOCKED_INTERNAL_ADMIN_PORTS = new Set([
  22, 23, 25, 53, 111, 135, 139, 389, 445, 636, 2375, 2376, 3306, 5432, 6379, 9200, 10250, 27017,
]);

function parseIpv4Octets(raw: string): readonly [number, number, number, number] | undefined {
  const parts = raw.split('.');
  if (parts.length !== 4) return undefined;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return undefined;
    if (p.length > 1 && p.startsWith('0')) return undefined; // reject octal ambiguity
    const n = Number.parseInt(p, 10);
    if (n < 0 || n > 255) return undefined;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function unwrapIpv4MappedIpv6(host: string): string | undefined {
  const lower = host.toLowerCase();
  // Dotted form: ::ffff:127.0.0.1 or 0:0:0:0:0:ffff:169.254.169.254
  const dotted = /^(?:::(?:ffff:)?|0:0:0:0:0:ffff:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(
    lower,
  );
  if (dotted?.[1]) return dotted[1];

  // Hex form: ::ffff:7f00:1 or ::ffff:a9fe:a9fe
  const hex = /^(?:::ffff:|0:0:0:0:0:ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] && hex[2]) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return undefined;
}

export function classifyIpOrHost(rawHost: string): IpAddressClass {
  const host = rawHost
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return 'unspecified';
  if (BLOCKED_METADATA_HOSTS.has(host)) return 'cloud-metadata';

  const unwrapped = unwrapIpv4MappedIpv6(host);
  if (unwrapped) {
    return classifyIpOrHost(unwrapped);
  }

  const v4 = parseIpv4Octets(host);
  if (v4) {
    const [a, b, c, d] = v4;
    if (a === 169 && b === 254 && c === 169 && d === 254) return 'cloud-metadata';
    if (a === 169 && b === 254 && c === 170 && d === 2) return 'cloud-metadata';
    if (a === 100 && b === 100 && c === 100 && d === 200) return 'cloud-metadata';
    if (a === 0) return 'unspecified';
    if (a === 127) return 'loopback';
    if (a === 169 && b === 254) return 'link-local';
    if (a === 10) return 'private-lan';
    if (a === 172 && b >= 16 && b <= 31) return 'private-lan';
    if (a === 192 && b === 168) return 'private-lan';
    if (a >= 224 && a <= 239) return 'multicast';
    return 'public';
  }

  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';

  if (host.includes(':')) {
    const noZone = host.split('%')[0] ?? host;
    if (noZone === '::' || noZone === '0:0:0:0:0:0:0:0') return 'unspecified';
    if (noZone === '::1' || noZone === '0:0:0:0:0:0:0:1') return 'loopback';
    if (noZone === 'fd00:ec2::254') return 'cloud-metadata';
    if (/^fe[89ab][0-9a-f]:/i.test(noZone) || noZone.startsWith('fe80:')) return 'link-local';
    if (/^f[cd][0-9a-f]{2}:/i.test(noZone)) return 'private-lan';
    if (/^ff[0-9a-f]{2}:/i.test(noZone)) return 'multicast';
    return 'public';
  }

  return 'hostname';
}

export function evaluateResolvedIpTrust(
  ipAddress: string,
  port: number,
  policy: MediaNetworkTrustPolicy = {},
  scheme: 'http:' | 'https:' | 'tcp:' | 'udp:' = 'http:',
): MediaTargetValidationResult {
  const normalizedHost = ipAddress
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const ipClass = classifyIpOrHost(normalizedHost);

  if (ipClass === 'cloud-metadata') {
    return { allowed: false, reason: 'blocked_cloud_metadata_ssrf', normalizedHost, port, ipClass };
  }
  if (ipClass === 'unspecified' || ipClass === 'multicast') {
    return { allowed: false, reason: `blocked_${ipClass}_target`, normalizedHost, port, ipClass };
  }

  const explicitlyAllowlisted = (policy.allowedHostnamesOrIps ?? []).some(
    (entry) =>
      entry
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '') === normalizedHost,
  );

  if (!policy.allowAdminPorts && !explicitlyAllowlisted && BLOCKED_INTERNAL_ADMIN_PORTS.has(port)) {
    return {
      allowed: false,
      reason: `blocked_internal_admin_port:${port}`,
      normalizedHost,
      port,
      ipClass,
    };
  }

  if (ipClass === 'loopback') {
    if (policy.allowLoopback || explicitlyAllowlisted) {
      return { allowed: true, normalizedHost, port, ipClass };
    }
    return { allowed: false, reason: 'blocked_loopback_target', normalizedHost, port, ipClass };
  }

  if (ipClass === 'link-local') {
    if (policy.allowLinkLocal || explicitlyAllowlisted) {
      return { allowed: true, normalizedHost, port, ipClass };
    }
    return { allowed: false, reason: 'blocked_link_local_target', normalizedHost, port, ipClass };
  }

  if (ipClass === 'private-lan') {
    if (policy.allowPrivateLan !== false || explicitlyAllowlisted) {
      return { allowed: true, normalizedHost, port, ipClass };
    }
    return { allowed: false, reason: 'blocked_private_lan_target', normalizedHost, port, ipClass };
  }

  if (ipClass === 'public') {
    if (policy.allowHttpsPublic && scheme === 'https:') {
      return { allowed: true, normalizedHost, port, ipClass };
    }
    return { allowed: false, reason: 'blocked_public_media_target', normalizedHost, port, ipClass };
  }

  return { allowed: false, reason: 'unclassified_resolved_address', normalizedHost, port, ipClass };
}

export function evaluateMediaUrlTrust(
  rawUrl: string,
  policy: MediaNetworkTrustPolicy = {},
): MediaTargetValidationResult & { readonly url?: URL } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'invalid_media_url' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'unsupported_media_url_scheme' };
  }
  if (parsed.username || parsed.password) {
    return { allowed: false, reason: 'blocked_url_credentials' };
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return { allowed: false, reason: 'empty_media_host' };

  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : parsed.protocol === 'https:'
      ? 443
      : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { allowed: false, reason: 'invalid_media_port' };
  }

  const ipClass = classifyIpOrHost(host);
  if (ipClass === 'cloud-metadata') {
    return {
      allowed: false,
      reason: 'blocked_cloud_metadata_ssrf',
      normalizedHost: host,
      port,
      ipClass,
    };
  }
  if (ipClass === 'hostname') {
    const explicitlyAllowlisted = (policy.allowedHostnamesOrIps ?? []).some(
      (entry) => entry.trim().toLowerCase() === host,
    );
    if (
      !policy.allowAdminPorts &&
      !explicitlyAllowlisted &&
      BLOCKED_INTERNAL_ADMIN_PORTS.has(port)
    ) {
      return {
        allowed: false,
        reason: `blocked_internal_admin_port:${port}`,
        normalizedHost: host,
        port,
        ipClass,
      };
    }
    if (
      !host.endsWith('.local') &&
      !explicitlyAllowlisted &&
      !(policy.allowHttpsPublic && parsed.protocol === 'https:')
    ) {
      return {
        allowed: false,
        reason: 'untrusted_external_media_hostname',
        normalizedHost: host,
        port,
        ipClass,
      };
    }
    return { allowed: true, normalizedHost: host, port, ipClass, url: parsed };
  }

  const res = evaluateResolvedIpTrust(host, port, policy, parsed.protocol);
  return res.allowed ? { ...res, url: parsed } : res;
}
