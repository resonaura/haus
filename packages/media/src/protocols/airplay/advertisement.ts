/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */
import { createHash } from 'node:crypto';
import { AIRPLAY_RECEIVER_CATEGORIES, type AirPlayReceiverCategory } from '@haus/core/media';

/**
 * Documented `_airplay._tcp` 64-bit feature flags (split into `0xLOW,0xHIGH` hex TXT string).
 * Only capabilities genuinely implemented and verified in a given configuration are advertised.
 */
export const AIRPLAY_FEATURE_BITS = {
  Audio: 1n << 9n,
  RedundantAudio: 1n << 11n,
  AudioPcm: 1n << 18n,
  AudioAlac: 1n << 19n,
  AudioAac: 1n << 20n,
  SupportsLegacyPairing: 1n << 27n,
  SupportsUnifiedMediaControl: 1n << 30n,
  SupportsCoreUtilsPairingAndEncryption: 1n << 38n,
  SupportsBufferedAudio: 1n << 40n,
  SupportsPTP: 1n << 41n,
  SupportsHKPairingAndAccessControl: 1n << 46n,
  SupportsTransientPairing: 1n << 48n,
} as const;

export interface ParsedAirPlayTxt {
  readonly deviceId?: string;
  readonly model?: string;
  readonly publicIdentity?: string;
  readonly groupUuid?: string;
  readonly featuresMask: bigint;
  readonly supportsAirPlay2Multiroom: boolean;
  readonly supportsPtpClock: boolean;
  readonly supportsHomeKitSpeakerPairing: boolean;
  readonly requiresPasswordOrPin: boolean;
}

export function parseAirPlayFeaturesField(raw?: string): bigint {
  if (!raw) return 0n;
  const parts = raw.split(',').map((p) => p.trim());
  const parseHex = (s?: string): bigint => {
    if (!s) return 0n;
    const clean = s.toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]+$/.test(clean)) return 0n;
    return BigInt(`0x${clean}`);
  };
  const low = parseHex(parts[0]);
  const high = parseHex(parts[1]);
  return (high << 32n) | (low & 0xffffffffn);
}

export function formatAirPlayFeaturesField(mask: bigint): string {
  const low = Number(mask & 0xffffffffn) >>> 0;
  const high = Number((mask >> 32n) & 0xffffffffn) >>> 0;
  return high > 0
    ? `0x${low.toString(16).toUpperCase()},0x${high.toString(16).toUpperCase()}`
    : `0x${low.toString(16).toUpperCase()}`;
}

export function parseAirPlayAdvertisementTxt(
  txt: Readonly<Record<string, string>>,
): ParsedAirPlayTxt {
  const featuresMask = parseAirPlayFeaturesField(txt.features ?? txt.ft);
  const flags = Number.parseInt(String(txt.flags ?? txt.sf ?? '0').replace(/^0x/i, ''), 16) || 0;

  return {
    deviceId: txt.deviceid ?? txt.id,
    model: txt.model ?? txt.am,
    publicIdentity: txt.pi ?? txt.psi,
    groupUuid: txt.gid,
    featuresMask,
    supportsAirPlay2Multiroom:
      (featuresMask & AIRPLAY_FEATURE_BITS.SupportsBufferedAudio) !== 0n &&
      (featuresMask & AIRPLAY_FEATURE_BITS.SupportsPTP) !== 0n,
    supportsPtpClock: (featuresMask & AIRPLAY_FEATURE_BITS.SupportsPTP) !== 0n,
    supportsHomeKitSpeakerPairing:
      (featuresMask & AIRPLAY_FEATURE_BITS.SupportsHKPairingAndAccessControl) !== 0n,
    requiresPasswordOrPin: (flags & 0x80) !== 0 || txt.pw === 'true' || txt.pw === '1',
  };
}

export interface AirPlayReceiverAdvertisementSpec {
  readonly hubId: string;
  readonly friendlyName: string;
  readonly category: AirPlayReceiverCategory;
  readonly port: number;
  readonly deviceMacId: string;
  readonly ed25519PublicKeyHex: string;
  readonly ptpAvailable: boolean;
  readonly appleHomeEnabled: boolean;
  readonly requiresPin: boolean;
}

/**
 * Builds truthful `_airplay._tcp` and `_raop._tcp` DNS-SD advertisements.
 * Advertises PTP / AirPlay 2 multiroom & Apple Home speaker pairing ONLY when `ptpAvailable` / `appleHomeEnabled` are active.
 */
export function buildAirPlayReceiverAdvertisements(spec: AirPlayReceiverAdvertisementSpec): {
  readonly airplayService: {
    readonly name: string;
    readonly type: '_airplay._tcp';
    readonly port: number;
    readonly txt: Record<string, string>;
  };
  readonly raopService: {
    readonly name: string;
    readonly type: '_raop._tcp';
    readonly port: number;
    readonly txt: Record<string, string>;
  };
} {
  let mask =
    AIRPLAY_FEATURE_BITS.Audio |
    AIRPLAY_FEATURE_BITS.RedundantAudio |
    AIRPLAY_FEATURE_BITS.AudioPcm |
    AIRPLAY_FEATURE_BITS.AudioAlac |
    AIRPLAY_FEATURE_BITS.AudioAac |
    AIRPLAY_FEATURE_BITS.SupportsCoreUtilsPairingAndEncryption |
    AIRPLAY_FEATURE_BITS.SupportsTransientPairing;

  if (spec.ptpAvailable) {
    mask |=
      AIRPLAY_FEATURE_BITS.SupportsBufferedAudio |
      AIRPLAY_FEATURE_BITS.SupportsPTP |
      AIRPLAY_FEATURE_BITS.SupportsUnifiedMediaControl;
  }
  if (spec.appleHomeEnabled && spec.ptpAvailable) {
    mask |= AIRPLAY_FEATURE_BITS.SupportsHKPairingAndAccessControl;
  }

  const categoryMeta = AIRPLAY_RECEIVER_CATEGORIES[spec.category];
  const publicUuid = createHash('sha256')
    .update(`haus-airplay-pi:${spec.hubId}`)
    .digest('hex')
    .slice(0, 32)
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

  const flags = spec.requiresPin ? '0x84' : '0x4';
  const compactHexMac = spec.deviceMacId.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();

  return {
    airplayService: {
      name: spec.friendlyName,
      type: '_airplay._tcp',
      port: spec.port,
      txt: {
        acl: '0',
        deviceid: spec.deviceMacId.toUpperCase(),
        features: formatAirPlayFeaturesField(mask),
        flags,
        model: categoryMeta.advertisedModelToken,
        manufacturer: 'Haus',
        pi: publicUuid,
        pk: spec.ed25519PublicKeyHex,
        srcvers: '366.0',
        vv: '2',
      },
    },
    raopService: {
      name: `${compactHexMac}@${spec.friendlyName}`,
      type: '_raop._tcp',
      port: spec.port,
      txt: {
        ch: '2',
        cn: '0,1,2',
        da: 'true',
        et: '0,4',
        ft: formatAirPlayFeaturesField(mask),
        md: '0,1,2',
        am: categoryMeta.advertisedModelToken,
        pk: spec.ed25519PublicKeyHex,
        pw: spec.requiresPin ? 'true' : 'false',
        sf: flags,
        sr: '44100',
        ss: '16',
        tp: 'UDP',
        vn: '65537',
        vs: '366.0',
      },
    },
  };
}
