/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { networkInterfaces } from 'node:os';

export interface ResolvedCalibrationOrigin {
  readonly origin: string;
  readonly isHttps: boolean;
  readonly isLoopback: boolean;
  readonly qrReachableFromPhone: boolean;
  readonly secureContextRequired: boolean;
  readonly qrReachabilityReason?: string;
  readonly selfSignedTls?: boolean;
  readonly certificateDownloadUrl?: string;
}

export interface LocalBrowserHttpsHint {
  readonly port: number;
  readonly selfSigned: boolean;
}

function isStandardLoopbackHost(hostname: string): boolean {
  const h = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function findPrimaryLanIpv4(): string | undefined {
  const ifaces = networkInterfaces();
  const candidates: string[] = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address.startsWith('169.254.')) continue;
      candidates.push(entry.address);
    }
  }
  return (
    candidates.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.')) ?? candidates[0]
  );
}

function normalizeOrigin(raw: string): string | undefined {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

export function classifyCalibrationOrigin(rawOrigin: string): ResolvedCalibrationOrigin {
  const normalized = normalizeOrigin(rawOrigin) ?? rawOrigin.replace(/\/+$/, '');
  let hostname = '';
  let protocol = 'http:';
  try {
    const parsed = new URL(normalized);
    hostname = parsed.hostname;
    protocol = parsed.protocol;
  } catch {
    hostname = '127.0.0.1';
  }

  const isHttps = protocol === 'https:';
  const isLoopback = isStandardLoopbackHost(hostname);
  const qrReachableFromPhone = !isLoopback && isHttps;
  const secureContextRequired = !isHttps;

  let qrReachabilityReason: string | undefined;
  if (isLoopback) {
    qrReachabilityReason =
      'Calibration URL resolves only to loopback (localhost/127.0.0.1), which a smartphone cannot reach. Configure a LAN/HTTPS Hub address (HAUS_PUBLIC_URL or TLS reverse proxy), or use This Computer Mic.';
  } else if (!isHttps) {
    qrReachabilityReason =
      'Phone browser microphone capture requires a trusted HTTPS origin. Configure HTTPS (HAUS_PUBLIC_URL or TLS reverse proxy), use the Haus Mobile App, or use This Computer Mic.';
  }

  return {
    origin: normalized,
    isHttps,
    isLoopback,
    qrReachableFromPhone,
    secureContextRequired,
    ...(qrReachabilityReason ? { qrReachabilityReason } : {}),
  };
}

/**
 * Resolves the best reachable origin for QR-based cross-device calibration without
 * silently emitting unreachable `http://127.0.0.1` URLs as phone-reachable.
 */
export function resolveCalibrationOrigin(
  req: object,
  explicitOrigin?: string,
  localBrowserHttps?: LocalBrowserHttpsHint,
): ResolvedCalibrationOrigin {
  const upgradeToLocalHttps = (
    classified: ResolvedCalibrationOrigin,
  ): ResolvedCalibrationOrigin => {
    if (!localBrowserHttps || classified.isHttps) return classified;
    let host = '';
    try {
      host = new URL(classified.origin).hostname;
    } catch {
      host = '';
    }
    const targetHost =
      host && !isStandardLoopbackHost(host) ? host : (findPrimaryLanIpv4() ?? host);
    if (!targetHost || isStandardLoopbackHost(targetHost)) return classified;
    const httpsOrigin = `https://${targetHost}:${localBrowserHttps.port}`;
    const upgraded = classifyCalibrationOrigin(httpsOrigin);
    return {
      ...upgraded,
      selfSignedTls: localBrowserHttps.selfSigned,
      certificateDownloadUrl: `${httpsOrigin}/api/media/calibration/cert.pem`,
    };
  };

  const explicit = explicitOrigin ? normalizeOrigin(explicitOrigin) : undefined;
  if (explicit) {
    const classified = classifyCalibrationOrigin(explicit);
    if (!classified.isLoopback) return upgradeToLocalHttps(classified);
  }

  const configuredPublic = process.env.HAUS_PUBLIC_URL
    ? normalizeOrigin(process.env.HAUS_PUBLIC_URL)
    : undefined;
  if (configuredPublic) {
    const classified = classifyCalibrationOrigin(configuredPublic);
    if (!classified.isLoopback) return upgradeToLocalHttps(classified);
  }

  const r = req as {
    protocol?: string;
    headers?: Record<string, string | string[] | undefined>;
    socket?: { localPort?: number; encrypted?: boolean };
  };
  const forwardedProto = String(r.headers?.['x-forwarded-proto'] ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  const proto =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : r.socket?.encrypted
        ? 'https'
        : r.protocol === 'https'
          ? 'https'
          : 'http';
  const rawHost = String(r.headers?.['x-forwarded-host'] ?? r.headers?.host ?? '')
    .split(',')[0]
    ?.trim();

  if (rawHost) {
    const direct = normalizeOrigin(`${proto}://${rawHost}`);
    if (direct) {
      const classified = classifyCalibrationOrigin(direct);
      if (!classified.isLoopback) return upgradeToLocalHttps(classified);
      const parsed = new URL(direct);
      const lanIp = findPrimaryLanIpv4();
      if (lanIp) {
        if (localBrowserHttps && proto !== 'https') {
          return upgradeToLocalHttps(
            classifyCalibrationOrigin(`http://${lanIp}:${parsed.port || 4100}`),
          );
        }
        const portSuffix = parsed.port ? `:${parsed.port}` : '';
        return classifyCalibrationOrigin(`${proto}://${lanIp}${portSuffix}`);
      }
      return classified;
    }
  }

  const lanIp = findPrimaryLanIpv4();
  const port = r.socket?.localPort ?? 4100;
  if (lanIp) {
    return upgradeToLocalHttps(classifyCalibrationOrigin(`${proto}://${lanIp}:${port}`));
  }
  return classifyCalibrationOrigin(explicit ?? `${proto}://127.0.0.1:${port}`);
}
