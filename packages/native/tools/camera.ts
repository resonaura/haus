/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * C tables and test vectors for camera admission (Phase 78 §51), generated from
 * packages/core/src/capabilities/camera.ts and its shared vectors. Called by tools/caps.ts.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CAMERA_PLATFORMS,
  CAMERA_SERVICE_TYPES,
  HAP_CAMERA_SERVICES,
  HOMEKIT_CAMERA_CATEGORIES,
  MATTER_CAMERA_CLUSTERS,
  MATTER_CAMERA_DEVICE_TYPES,
} from '../../core/src/capabilities/camera.ts';

interface EvidenceVector {
  readonly name: string;
  readonly evidence: {
    readonly matterDeviceTypes?: readonly number[];
    readonly matterClusters?: readonly number[];
    readonly homekitCategory?: number;
    readonly hapServices?: readonly string[];
    readonly serviceTypes?: readonly string[];
    readonly platforms?: readonly string[];
  };
  readonly signals: readonly string[];
}

interface AdvertVector {
  readonly name: string;
  readonly details: Readonly<Record<string, string>>;
  readonly camera: boolean;
}

const words = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
const hex = (value: number): string => `0x${value.toString(16).padStart(4, '0')}u`;
const quote = (text: string): string => JSON.stringify(text);

function table(prefix: string, entries: Readonly<Record<string, number>>, format = hex): string[] {
  const names = Object.entries(entries);
  return [
    ...names.map(([name, value]) => `#define ${prefix}_${words(name)} ${format(value)}`),
    `#define ${prefix}_COUNT ${names.length}u`,
    `#define ${prefix}_LIST { ${names.map(([name]) => `${prefix}_${words(name)}`).join(', ')} }`,
  ];
}

export function cameraIdsHeader(banner: string): string {
  return [
    banner,
    '#ifndef HAUS_CAMERA_IDS_H',
    '#define HAUS_CAMERA_IDS_H',
    '',
    '/* Matter device types carrying camera or AV streams. */',
    ...table('HAUS_CAMERA_MATTER_DT', MATTER_CAMERA_DEVICE_TYPES),
    '',
    '/* Matter clusters that only camera/AV-stream producers expose. */',
    ...table('HAUS_CAMERA_MATTER_CLUSTER', MATTER_CAMERA_CLUSTERS),
    '',
    '/* HomeKit accessory categories (HAP `ci`). */',
    ...table('HAUS_CAMERA_HOMEKIT_CATEGORY', HOMEKIT_CAMERA_CATEGORIES, (v) => `${v}u`),
    '',
    '/* HAP service types, short form of 0000XXXX-0000-1000-8000-0026BB765291. */',
    ...table('HAUS_CAMERA_HAP_SERVICE', HAP_CAMERA_SERVICES, (v) => `0x${v.toString(16)}u`),
    '',
    '/* DNS-SD service types (normalized: lowercase, no `.local`, no trailing dot). */',
    `#define HAUS_CAMERA_SERVICE_TYPE_COUNT ${CAMERA_SERVICE_TYPES.length}u`,
    `#define HAUS_CAMERA_SERVICE_TYPE_LIST { ${CAMERA_SERVICE_TYPES.map(quote).join(', ')} }`,
    '',
    '/* Entity platforms or discovered capability names that expose camera media. */',
    `#define HAUS_CAMERA_PLATFORM_COUNT ${CAMERA_PLATFORMS.length}u`,
    `#define HAUS_CAMERA_PLATFORM_LIST { ${CAMERA_PLATFORMS.map(quote).join(', ')} }`,
    '',
    '#endif',
    '',
  ].join('\n');
}

const SIGNAL_MACROS: Readonly<Record<string, string>> = {
  'matter-device-type': 'HAUS_CAMERA_SIGNAL_MATTER_DEVICE_TYPE',
  'matter-cluster': 'HAUS_CAMERA_SIGNAL_MATTER_CLUSTER',
  'homekit-category': 'HAUS_CAMERA_SIGNAL_HOMEKIT_CATEGORY',
  'hap-service': 'HAUS_CAMERA_SIGNAL_HAP_SERVICE',
  'service-type': 'HAUS_CAMERA_SIGNAL_SERVICE_TYPE',
  platform: 'HAUS_CAMERA_SIGNAL_PLATFORM',
};

function numbers(values: readonly number[] | undefined): string {
  return values?.length ? `{ ${values.map((v) => `${v}u`).join(', ')} }` : '{ 0u }';
}

function strings(values: readonly string[] | undefined): string {
  return values?.length ? `{ ${values.map(quote).join(', ')} }` : '{ "" }';
}

const VECTOR_MAX = 8;

function evidenceVector(v: EvidenceVector): string[] {
  const e = v.evidence;
  const lists = [e.matterDeviceTypes, e.matterClusters, e.hapServices, e.serviceTypes, e.platforms];
  if (lists.some((list) => (list?.length ?? 0) > VECTOR_MAX))
    throw new Error(`camera vector ${v.name} exceeds ${VECTOR_MAX} entries in a list`);
  const mask = v.signals.map((s) => {
    const name = SIGNAL_MACROS[s];
    if (!name) throw new Error(`unknown camera signal ${s} in vector ${v.name}`);
    return name;
  });
  return [
    `    { ${quote(v.name)}, ${numbers(e.matterDeviceTypes)}, ${e.matterDeviceTypes?.length ?? 0}u,`,
    `      ${numbers(e.matterClusters)}, ${e.matterClusters?.length ?? 0}u, ${e.homekitCategory ?? -1},`,
    `      ${strings(e.hapServices)}, ${e.hapServices?.length ?? 0}u,`,
    `      ${strings(e.serviceTypes)}, ${e.serviceTypes?.length ?? 0}u,`,
    `      ${strings(e.platforms)}, ${e.platforms?.length ?? 0}u, ${mask.length ? mask.join(' | ') : '0u'} },`,
  ];
}

const nullable = (value: string | undefined): string =>
  value === undefined ? 'NULL' : quote(value);

export function cameraVectorsHeader(banner: string, vectorsPath: string): string {
  const { evidence, adverts } = JSON.parse(readFileSync(resolve(vectorsPath), 'utf8')) as {
    readonly evidence: readonly EvidenceVector[];
    readonly adverts: readonly AdvertVector[];
  };
  return [
    banner,
    '/* Test vectors shared with packages/core/test/capabilities/camera.test.ts. */',
    '#ifndef HAUS_CAMERA_VECTORS_H',
    '#define HAUS_CAMERA_VECTORS_H',
    '',
    `#define HAUS_CAMERA_VECTOR_MAX ${VECTOR_MAX}`,
    '',
    'typedef struct {',
    '    const char *name;',
    '    uint32_t matter_device_types[HAUS_CAMERA_VECTOR_MAX];',
    '    size_t matter_device_type_count;',
    '    uint32_t matter_clusters[HAUS_CAMERA_VECTOR_MAX];',
    '    size_t matter_cluster_count;',
    '    int32_t homekit_category;',
    '    const char *hap_services[HAUS_CAMERA_VECTOR_MAX];',
    '    size_t hap_service_count;',
    '    const char *service_types[HAUS_CAMERA_VECTOR_MAX];',
    '    size_t service_type_count;',
    '    const char *platforms[HAUS_CAMERA_VECTOR_MAX];',
    '    size_t platform_count;',
    '    uint32_t signals;',
    '} haus_camera_vector_t;',
    '',
    'typedef struct {',
    '    const char *name;',
    '    const char *service_type;',
    '    const char *dt;',
    '    const char *ci;',
    '    int camera;',
    '} haus_camera_advert_vector_t;',
    '',
    `#define HAUS_CAMERA_VECTOR_COUNT ${evidence.length}u`,
    '#define HAUS_CAMERA_VECTORS { \\',
    ...evidence.flatMap(evidenceVector).map((line) => `${line} \\`),
    '}',
    '',
    `#define HAUS_CAMERA_ADVERT_VECTOR_COUNT ${adverts.length}u`,
    '#define HAUS_CAMERA_ADVERT_VECTORS { \\',
    ...adverts.map(
      (v) =>
        `    { ${quote(v.name)}, ${nullable(v.details.serviceType)}, ${nullable(v.details.DT)}, ${nullable(v.details.ci)}, ${v.camera ? 1 : 0} }, \\`,
    ),
    '}',
    '',
    '#endif',
    '',
  ].join('\n');
}
