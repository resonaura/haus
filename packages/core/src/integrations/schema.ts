/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ExecutionCapabilities, ExecutionKind, ExecutionRuntime } from '../cluster/types.js';

export const ALL_CONTROLLERS: readonly ExecutionKind[] = ['nano', 'mini', 'air', 'hub', 'desktop'];
export const LINUX_TARGETS: readonly ExecutionKind[] = ['air', 'hub', 'desktop'];
export const BLE_TARGETS: readonly ExecutionKind[] = ['mini', 'air', 'hub', 'desktop', 'mobile'];

export const EXCLUDED_TARGET_MARKETS = ['RU', 'KP'] as const;

export type VerificationStatus =
  | 'DISCOVERED'
  | 'UPSTREAM_VERIFIED'
  | 'NO_UPSTREAM_INTEGRATION'
  | 'LICENSE_REVIEW_REQUIRED'
  | 'AUTHORIZATION_REQUIRED'
  | 'IMPLEMENTED'
  | 'BUILD_VERIFIED'
  | 'HOST_VERIFIED'
  | 'SIMULATION_VERIFIED'
  | 'LIVE_DEVICE_VERIFIED'
  | 'HIL_REQUIRED'
  | 'HIL_VERIFIED'
  | 'SECURITY_REVIEW_REQUIRED'
  | 'NOT_VERIFIED';

export type IntegrationSourceType =
  'HA_CORE' | 'HACS' | 'HA_CUSTOM' | 'EXISTING_HAUS' | 'APPROVED_REFERENCE';

export type IntegrationProviderKind =
  | 'haus_native'
  | 'embedded_native'
  | 'declarative_v1'
  | 'wasm'
  | 'ha_core'
  | 'hacs'
  | 'homebridge'
  | 'scrypted'
  | 'docker'
  | 'matter'
  | 'homekit'
  | 'haus_bridge';

export type TransportKind =
  | 'lan_http'
  | 'lan_https'
  | 'lan_udp'
  | 'lan_tcp'
  | 'lan_ws'
  | 'mqtt'
  | 'mqtts'
  | 'cloud_https'
  | 'ble'
  | 'thread'
  | 'zigbee';

export type DiscoveryKind =
  | 'mdns'
  | 'ssdp'
  | 'udp_broadcast'
  | 'dhcp'
  | 'ble_adv'
  | 'mqtt'
  | 'cloud_account'
  | 'manual_ip'
  | 'qr_code';

export type LocalDependency = 'local_only' | 'local_preferred' | 'hybrid' | 'cloud_required';

export type ProtocolOverlap = 'none' | 'partial' | 'bridge_only' | 'full';

export type IntegrationTier = 'P0' | 'P1' | 'P2';

export interface UpstreamProvenance {
  readonly repository: string;
  readonly sourceType: IntegrationSourceType;
  readonly version: string;
  readonly commitSha?: string;
  readonly spdxLicense: string;
  readonly dependencyLicenses: readonly string[];
  readonly protocolLibrary?: string;
}

export interface ProviderResourceCost {
  readonly flashKb: number;
  readonly staticRamKb: number;
  readonly peakHeapKb: number;
  readonly sockets: number;
}

export interface IntegrationProviderSpec {
  readonly id: string;
  readonly kind: IntegrationProviderKind;
  readonly label: string;
  readonly runtime: ExecutionRuntime;
  readonly transports: readonly TransportKind[];
  readonly requiresBle: boolean;
  readonly requiresInternet: boolean;
  readonly targets: readonly ExecutionKind[];
  readonly status: readonly VerificationStatus[];
  readonly priority: number;
  readonly embeddedDriverBit?: number;
  readonly resourceCost?: ProviderResourceCost;
  readonly limitations?: readonly string[];
}

export interface LogicalIntegrationSpec {
  readonly id: string;
  readonly name: string;
  readonly tier: IntegrationTier;
  readonly brands: readonly string[];
  readonly oemAliases: readonly string[];
  readonly domains: readonly string[];
  readonly upstream: readonly UpstreamProvenance[];
  readonly categories: readonly string[];
  readonly supportedModels: readonly string[];
  readonly regions: readonly string[];
  readonly discovery: readonly DiscoveryKind[];
  readonly authKind:
    'none' | 'api_key' | 'oauth2' | 'qr_device_sharing' | 'local_token' | 'credentials';
  readonly localDependency: LocalDependency;
  readonly matterOverlap: ProtocolOverlap;
  readonly homekitOverlap: ProtocolOverlap;
  readonly requiresGateway: boolean;
  readonly providers: readonly IntegrationProviderSpec[];
  readonly securityReview: VerificationStatus;
  readonly status: readonly VerificationStatus[];
  readonly notes?: string;
}

export interface ExcludedCandidateSpec {
  readonly id: string;
  readonly name: string;
  readonly regions: readonly string[];
  readonly status: 'NO_UPSTREAM_INTEGRATION';
  readonly reason: string;
  readonly oemNote?: string;
}

export interface CountryCatalogEntry {
  readonly code: string;
  readonly name: string;
  readonly regionProfileId: string;
  readonly confidence: 'high' | 'medium' | 'preliminary' | 'no_data';
  readonly rankedIntegrations: readonly string[];
  readonly nanoRecommended: readonly string[];
  readonly oemMappings: Readonly<Record<string, string>>;
  readonly notes?: string;
}

export interface RegionalFirmwareProfile {
  readonly id: string;
  readonly name: string;
  readonly countries: readonly string[];
  readonly mandatoryBase: readonly ('matter-onnet' | 'hap-ip' | 'mqtt' | 'wled' | 'shelly')[];
  readonly drivers: readonly string[];
  readonly driverFlags: readonly string[];
  readonly bleEnabled: false;
  readonly notes: string;
}

export interface ProviderResolutionResult {
  readonly integrationId: string;
  readonly selected?: IntegrationProviderSpec;
  readonly compatible: readonly IntegrationProviderSpec[];
  readonly rejected: ReadonlyArray<{ readonly providerId: string; readonly reason: string }>;
  readonly requiresRemoteNode: boolean;
  readonly warnings: readonly string[];
}

/** Capability-driven provider resolver: never hardcodes hub model names. */
export function resolveIntegrationProvider(
  spec: LogicalIntegrationSpec,
  caps: ExecutionCapabilities,
  preferredProviderId?: string,
): ProviderResolutionResult {
  const compatible: IntegrationProviderSpec[] = [];
  const rejected: Array<{ readonly providerId: string; readonly reason: string }> = [];
  const warnings: string[] = [];

  for (const provider of spec.providers) {
    if (!provider.targets.includes(caps.kind)) {
      rejected.push({ providerId: provider.id, reason: `target_${caps.kind}_unsupported` });
      continue;
    }
    if (!caps.runtimes.includes(provider.runtime)) {
      rejected.push({ providerId: provider.id, reason: `runtime_${provider.runtime}_unavailable` });
      continue;
    }
    if (provider.requiresBle && !caps.ble) {
      rejected.push({ providerId: provider.id, reason: 'ble_unavailable_on_node' });
      continue;
    }
    if (provider.requiresInternet && !caps.internet) {
      rejected.push({ providerId: provider.id, reason: 'internet_unavailable_on_node' });
      continue;
    }
    compatible.push(provider);
  }

  compatible.sort((a, b) => a.priority - b.priority);
  const selected =
    (preferredProviderId ? compatible.find((p) => p.id === preferredProviderId) : undefined) ??
    compatible[0];

  if (spec.status.includes('AUTHORIZATION_REQUIRED')) {
    warnings.push(
      'Cloud API requires HAUS-owned client authorization before production activation.',
    );
  }
  if (spec.status.includes('LICENSE_REVIEW_REQUIRED')) {
    warnings.push('Upstream license review required prior to commercial distribution.');
  }
  if (!selected) {
    warnings.push(
      'No compatible local provider on this node; requires another HAUS node or bridge with matching capabilities.',
    );
  }

  return {
    integrationId: spec.id,
    selected,
    compatible,
    rejected,
    requiresRemoteNode: !selected,
    warnings,
  };
}

export interface ProfileSwitchImpact {
  readonly fromProfileId: string;
  readonly toProfileId: string;
  readonly retainedDrivers: readonly string[];
  readonly addedDrivers: readonly string[];
  readonly removedDrivers: readonly string[];
  readonly impactedActiveDrivers: readonly string[];
  readonly safeWithoutMigration: boolean;
}

/** Checks whether switching regional firmware profiles would drop any actively used driver. */
export function evaluateRegionalProfileSwitch(
  fromProfile: RegionalFirmwareProfile,
  toProfile: RegionalFirmwareProfile,
  activeIntegrationIds: readonly string[],
): ProfileSwitchImpact {
  const fromSet = new Set(fromProfile.drivers);
  const toSet = new Set(toProfile.drivers);
  const retainedDrivers = fromProfile.drivers.filter((d) => toSet.has(d));
  const addedDrivers = toProfile.drivers.filter((d) => !fromSet.has(d));
  const removedDrivers = fromProfile.drivers.filter((d) => !toSet.has(d));
  const activeSet = new Set(activeIntegrationIds);
  const impactedActiveDrivers = removedDrivers.filter((d) => activeSet.has(d));
  return {
    fromProfileId: fromProfile.id,
    toProfileId: toProfile.id,
    retainedDrivers,
    addedDrivers,
    removedDrivers,
    impactedActiveDrivers,
    safeWithoutMigration: impactedActiveDrivers.length === 0,
  };
}
