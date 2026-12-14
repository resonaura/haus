/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CapabilityId } from '@haus/core/capabilities';

/*
 * Composable Hub runtime profiles (Phase 78 §9.1). The composition root mounts a feature's
 * modules only when the resolved profile includes it, so disabling a heavy domain never
 * initializes its runtime (recording workers, camera sessions, Python runtime). The core
 * domains (auth, home, storage, preferences, live, backups, status) are always mounted.
 */

export const HUB_FEATURES = [
  'smart-home',
  'kitsune',
  'media',
  'camera',
  'nvr',
  'ai',
  'cluster',
] as const;
export type HubFeature = (typeof HUB_FEATURES)[number];

/** Named profiles; `full` (the default) keeps the existing Full Hub composition. */
export const HUB_PROFILES: Readonly<Record<string, readonly HubFeature[]>> = {
  core: [],
  'smart-home': ['smart-home'],
  kitsune: ['smart-home', 'kitsune'],
  media: ['media'],
  nvr: ['camera', 'nvr'],
  ai: ['camera', 'nvr', 'ai'],
  cluster: ['cluster'],
  full: HUB_FEATURES,
};

/** A feature cannot run without these. */
const REQUIRES: Readonly<Partial<Record<HubFeature, readonly HubFeature[]>>> = {
  kitsune: ['smart-home'],
  // Live sessions, snapshots, talkback and warm streams run on the recording runtime today,
  // and camera discovery requires device discovery (the LAN scanner lives in commissioning).
  camera: ['nvr', 'smart-home'],
  nvr: ['camera'],
  ai: ['camera', 'nvr'],
};

/** Capabilities each feature serves; reported `not-compiled` (reason `profile`) when off. */
export const FEATURE_CAPABILITIES: Readonly<Record<HubFeature, readonly CapabilityId[]>> = {
  'smart-home': [
    'device.discovery',
    'device.commissioning',
    'protocol.matter.controller',
    'protocol.homekit.ip',
    'protocol.homekit.ble',
    'protocol.homekit.bridge',
    'protocol.mqtt.client',
    'protocol.mqtt.broker',
    'integration.native',
    'integration.apps',
  ],
  kitsune: ['integration.kitsune.full'],
  media: [
    'media.audio.stream',
    'media.audio.route',
    'media.audio.calibration',
    'media.multiroom',
    'media.intercom',
    'media.airplay.sender',
    'media.airplay.receiver',
    'media.chromecast.sender',
    'media.chromecast.receiver',
    'media.bluetoothAudio',
    'media.systemAudioCapture',
  ],
  camera: ['camera.discovery', 'camera.live', 'camera.talkback', 'camera.homekit'],
  nvr: ['camera.recording', 'camera.nvr'],
  ai: ['camera.ai'],
  cluster: ['hub.cluster', 'hub.cluster.coordinator'],
};

export interface HubProfile {
  /** The profile expression as configured, normalized (for diagnostics and the manifest). */
  readonly name: string;
  readonly features: ReadonlySet<HubFeature>;
  /** Capabilities of the features this profile leaves out. */
  readonly disabled: readonly CapabilityId[];
}

function isFeature(value: string): value is HubFeature {
  return (HUB_FEATURES as readonly string[]).includes(value);
}

/**
 * Resolves `HAUS_HUB_PROFILE`: a comma- or plus-separated list of profile or feature names,
 * for example `smart-home,media` or `core+camera`. Empty means `full`. Unknown names are
 * rejected rather than ignored, so a typo cannot silently disable or enable a domain.
 */
export function resolveHubProfile(value: string | undefined): HubProfile {
  const names = (value ?? '')
    .split(/[,+\s]+/)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (names.length === 0) names.push('full');
  const features = new Set<HubFeature>();
  const add = (feature: HubFeature): void => {
    if (features.has(feature)) return;
    features.add(feature);
    for (const required of REQUIRES[feature] ?? []) add(required);
  };
  for (const name of names) {
    const profile = HUB_PROFILES[name];
    if (profile) profile.forEach(add);
    else if (isFeature(name)) add(name);
    else throw new Error(`unknown_hub_profile:${name}`);
  }
  const disabled = HUB_FEATURES.filter((feature) => !features.has(feature)).flatMap(
    (feature) => FEATURE_CAPABILITIES[feature],
  );
  return { name: [...new Set(names)].join(','), features, disabled };
}
