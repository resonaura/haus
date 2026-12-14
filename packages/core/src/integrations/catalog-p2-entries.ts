/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  ALL_CONTROLLERS,
  BLE_TARGETS,
  LINUX_TARGETS,
  type LogicalIntegrationSpec,
} from './schema.js';
import { P2_SEEDS_A } from './catalog-p2-seeds-a.js';
import { P2_SEEDS_B } from './catalog-p2-seeds-b.js';

const P2_SEEDS = [...P2_SEEDS_A, ...P2_SEEDS_B];

export const REGIONAL_INTEGRATIONS_P2: readonly LogicalIntegrationSpec[] = P2_SEEDS.map((s) => ({
  id: s.id,
  name: s.name,
  tier: 'P2',
  brands: [s.name],
  oemAliases: [],
  domains: [s.id],
  upstream: [
    {
      repository: s.repo.startsWith('home-assistant/core:')
        ? `https://github.com/home-assistant/core/tree/dev/homeassistant/components/${s.repo.split(':')[1]}`
        : `https://github.com/${s.repo}`,
      sourceType: s.sourceType,
      version: s.version,
      ...(s.commitSha ? { commitSha: s.commitSha } : {}),
      spdxLicense: s.spdx,
      dependencyLicenses: [s.spdx],
      protocolLibrary: s.lib,
    },
  ],
  categories: s.categories,
  supportedModels: [s.lib],
  regions: s.regions,
  discovery: s.requiresBle
    ? ['ble_adv']
    : s.local === 'cloud_required'
      ? ['cloud_account']
      : ['mdns', 'manual_ip'],
  authKind: s.local === 'cloud_required' ? 'credentials' : 'local_token',
  localDependency: s.local,
  matterOverlap: 'partial',
  homekitOverlap: 'none',
  requiresGateway: [
    'fritzbox',
    'homematicip_cloud',
    'bosch_shc',
    'overkiz',
    'hue',
    'lutron_caseta',
    'vimar_byme_plus',
  ].includes(s.id),
  providers: [
    ...(s.embeddedBit !== undefined
      ? [
          {
            id: `${s.id}:embedded-native`,
            kind: 'embedded_native' as const,
            label: `Haus Embedded ${s.name}`,
            runtime: 'native' as const,
            transports: [s.id === 'echonetlite' ? ('lan_udp' as const) : ('lan_http' as const)],
            requiresBle: false,
            requiresInternet: false,
            targets: [...ALL_CONTROLLERS],
            status: ['IMPLEMENTED', 'BUILD_VERIFIED', 'HOST_VERIFIED', 'HIL_REQUIRED'] as const,
            priority: 1,
            embeddedDriverBit: s.embeddedBit,
            resourceCost: { flashKb: 3, staticRamKb: 0, peakHeapKb: 2, sockets: 1 },
          },
        ]
      : []),
    {
      id: `${s.id}:upstream`,
      kind: s.sourceType === 'HA_CORE' ? 'ha_core' : 'hacs',
      label: `${s.sourceType === 'HA_CORE' ? 'HA Core' : 'HACS'} ${s.name} (Kitsune)`,
      runtime: 'python',
      transports: s.requiresBle
        ? ['ble']
        : s.local === 'cloud_required'
          ? ['cloud_https']
          : ['lan_http'],
      requiresBle: Boolean(s.requiresBle),
      requiresInternet: s.local === 'cloud_required',
      targets: s.requiresBle ? [...BLE_TARGETS] : [...LINUX_TARGETS],
      status: ['UPSTREAM_VERIFIED', 'HIL_REQUIRED'],
      priority: 2,
    },
  ],
  securityReview: s.embeddedBit !== undefined ? 'HOST_VERIFIED' : 'NOT_VERIFIED',
  status:
    s.embeddedBit !== undefined
      ? ['UPSTREAM_VERIFIED', 'IMPLEMENTED', 'BUILD_VERIFIED', 'HOST_VERIFIED', 'HIL_REQUIRED']
      : ['UPSTREAM_VERIFIED', 'HIL_REQUIRED'],
  ...(s.notes ? { notes: s.notes } : {}),
}));
