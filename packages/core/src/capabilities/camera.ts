/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { DiscoveredCandidate } from '../commissioning/discovery-types.js';

/*
 * Camera admission (Phase 78 §51). This module is the single source of the identifiers that make
 * a device a camera/AV-media workload; packages/native/tools/camera.ts generates the C tables the
 * firmware and native core use from it. Classification relies on protocol facts only (device
 * types, clusters, accessory categories, services, metadata), never on names.
 */

/** Matter device types carrying camera or AV streams (connectedhomeip devices/Ids.h, Matter 1.5). */
export const MATTER_CAMERA_DEVICE_TYPES: Readonly<Record<string, number>> = {
  intercom: 0x0140,
  audioDoorbell: 0x0141,
  camera: 0x0142,
  videoDoorbell: 0x0143,
  floodlightCamera: 0x0144,
  snapshotCamera: 0x0145,
};

/** Matter clusters that only exist on camera/AV-stream producers (clusters/<name>/ClusterId.h). */
export const MATTER_CAMERA_CLUSTERS: Readonly<Record<string, number>> = {
  zoneManagement: 0x0550,
  cameraAvStreamManagement: 0x0551,
  cameraAvSettingsUserLevelManagement: 0x0552,
  webRtcTransportProvider: 0x0553,
  pushAvStreamTransport: 0x0555,
};

/** HomeKit accessory categories (HAP `ci`) that are cameras. */
export const HOMEKIT_CAMERA_CATEGORIES: Readonly<Record<string, number>> = {
  ipCamera: 17,
  videoDoorbell: 18,
};

/** HAP service types (short form of 0000XXXX-0000-1000-8000-0026BB765291) that are camera media. */
export const HAP_CAMERA_SERVICES: Readonly<Record<string, number>> = {
  cameraRtpStreamManagement: 0x110,
  cameraRecordingManagement: 0x204,
  cameraOperatingMode: 0x21a,
};

/** DNS-SD service types whose only purpose is serving camera media. */
export const CAMERA_SERVICE_TYPES: readonly string[] = ['_rtsp._tcp', '_axis-video._tcp'];

/** Entity platforms or discovered capability names that expose camera media. */
export const CAMERA_PLATFORMS: readonly string[] = ['camera'];

const HAP_BASE_UUID = '-0000-1000-8000-0026BB765291';

/** Facts gathered without starting any camera processing. Every field is optional evidence. */
export interface CameraEvidence {
  readonly matterDeviceTypes?: readonly number[];
  readonly matterClusters?: readonly number[];
  readonly homekitCategory?: number;
  /** Short numeric HAP service types or full HAP UUIDs. */
  readonly hapServices?: readonly (number | string)[];
  readonly serviceTypes?: readonly string[];
  /** Entity platforms (HA-style) or discovered capability names. */
  readonly platforms?: readonly string[];
}

export type CameraSignal =
  | 'matter-device-type'
  | 'matter-cluster'
  | 'homekit-category'
  | 'hap-service'
  | 'service-type'
  | 'platform';

export interface CameraClassification {
  readonly camera: boolean;
  /** Which kinds of evidence identified the workload; empty when not a camera. */
  readonly signals: readonly CameraSignal[];
}

const values = (table: Readonly<Record<string, number>>): ReadonlySet<number> =>
  new Set(Object.values(table));
const matterTypes = values(MATTER_CAMERA_DEVICE_TYPES);
const matterClusters = values(MATTER_CAMERA_CLUSTERS);
const homekitCategories = values(HOMEKIT_CAMERA_CATEGORIES);
const hapServices = values(HAP_CAMERA_SERVICES);

/** Normalizes `_rtsp._tcp.local.` and `_RTSP._tcp` to `_rtsp._tcp`. */
export function normalizeServiceType(type: string): string {
  return type
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/\.local$/, '');
}

/** Short HAP service type from a number, short hex or full Apple-base UUID; undefined otherwise. */
export function hapServiceCode(service: number | string): number | undefined {
  if (typeof service === 'number') return Number.isSafeInteger(service) ? service : undefined;
  const text = service.trim().toUpperCase();
  const short = text.endsWith(HAP_BASE_UUID) ? text.slice(0, -HAP_BASE_UUID.length) : text;
  if (!/^[0-9A-F]{1,8}$/.test(short)) return undefined;
  return Number.parseInt(short, 16);
}

export function classifyCameraWorkload(evidence: CameraEvidence): CameraClassification {
  const signals: CameraSignal[] = [];
  if (evidence.matterDeviceTypes?.some((t) => matterTypes.has(t)))
    signals.push('matter-device-type');
  if (evidence.matterClusters?.some((c) => matterClusters.has(c))) signals.push('matter-cluster');
  if (evidence.homekitCategory !== undefined && homekitCategories.has(evidence.homekitCategory))
    signals.push('homekit-category');
  if (
    evidence.hapServices?.some((s) => {
      const code = hapServiceCode(s);
      return code !== undefined && hapServices.has(code);
    })
  )
    signals.push('hap-service');
  if (evidence.serviceTypes?.some((t) => CAMERA_SERVICE_TYPES.includes(normalizeServiceType(t))))
    signals.push('service-type');
  if (evidence.platforms?.some((p) => CAMERA_PLATFORMS.includes(p.trim().toLowerCase())))
    signals.push('platform');
  return { camera: signals.length > 0, signals };
}

/** DNS-SD types whose `DT` TXT key is a Matter device type (commissionable, commissioner, operational). */
const MATTER_SERVICE_TYPES: readonly string[] = ['_matterc._udp', '_matterd._udp', '_matter._tcp'];
/** DNS-SD types whose `ci` TXT key is a HomeKit category (HAP over IP and over Thread). */
const HAP_SERVICE_TYPES: readonly string[] = ['_hap._tcp', '_hap._udp'];

const intField = (value: unknown): number | undefined => {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined;
  if (typeof value !== 'string' || !/^[0-9]{1,10}$/.test(value.trim())) return undefined;
  return Number(value.trim());
};

/**
 * Evidence carried by a discovery advertisement: the Matter commissionable `DT` TXT key (decimal
 * device type), the HAP `ci` TXT key (category, HAP over IP or Thread) and the DNS-SD service
 * type. Names are ignored.
 */
export function cameraEvidenceFromDiscovery(
  candidate: Pick<DiscoveredCandidate, 'details'>,
): CameraEvidence {
  const details = candidate.details;
  const serviceType = typeof details.serviceType === 'string' ? details.serviceType : undefined;
  const deviceType = intField(details.DT);
  const category = intField(details.ci);
  const type = serviceType ? normalizeServiceType(serviceType) : undefined;
  return {
    ...(serviceType ? { serviceTypes: [serviceType] } : {}),
    ...(deviceType !== undefined && type !== undefined && MATTER_SERVICE_TYPES.includes(type)
      ? { matterDeviceTypes: [deviceType] }
      : {}),
    ...(category !== undefined && type !== undefined && HAP_SERVICE_TYPES.includes(type)
      ? { homekitCategory: category }
      : {}),
  };
}
