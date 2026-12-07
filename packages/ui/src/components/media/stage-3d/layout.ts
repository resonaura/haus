/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  resolveDeviceChannelCapability,
  type DeviceAudioProfile,
  type PhysicalMediaDevice,
  type SpeakerRole,
} from '@haus/core/media';
import type { OrbitPreset } from '../../../canvas/orbit.js';

export type SpeakerFormFactor =
  'monitor' | 'pod' | 'center' | 'subwoofer' | 'height' | 'soundbar' | 'tower' | 'hub';

export type StageCameraPresetId = 'perspective' | 'top' | 'front';

export interface SpeakerPlacement3d {
  readonly position: readonly [number, number, number];
  readonly form: SpeakerFormFactor;
  readonly label: string;
  readonly isOverhead?: boolean;
}

/**
 * Generously spaced cinema/studio acoustic coordinates (meters) guaranteeing zero mesh overlap
 * even when soundbars, floorstanding towers, subwoofers, and overhead height pods coexist.
 */
export const SURROUND_ROLE_3D: Readonly<Record<SpeakerRole, SpeakerPlacement3d>> = {
  FL: { position: [-2.05, 0.94, -1.96], form: 'monitor', label: 'Front L' },
  FC: { position: [0, 0.56, -2.26], form: 'center', label: 'Center' },
  FR: { position: [2.05, 0.94, -1.96], form: 'monitor', label: 'Front R' },
  LFE: { position: [1.34, 0.3, -1.52], form: 'subwoofer', label: 'Subwoofer' },
  SL: { position: [-2.36, 0.96, 0.24], form: 'monitor', label: 'Surround L' },
  SR: { position: [2.36, 0.96, 0.24], form: 'monitor', label: 'Surround R' },
  BL: { position: [-1.48, 0.96, 2.04], form: 'monitor', label: 'Back L' },
  BR: { position: [1.48, 0.96, 2.04], form: 'monitor', label: 'Back R' },
  TFL: { position: [-1.34, 2.38, -0.92], form: 'height', label: 'Top Front L', isOverhead: true },
  TFR: { position: [1.34, 2.38, -0.92], form: 'height', label: 'Top Front R', isOverhead: true },
  TRL: { position: [-1.34, 2.38, 1.08], form: 'height', label: 'Top Rear L', isOverhead: true },
  TRR: { position: [1.34, 2.38, 1.08], form: 'height', label: 'Top Rear R', isOverhead: true },
  MONO: { position: [0, 0.9, -1.78], form: 'pod', label: 'Mono' },
};

export const STEREO_PAIR_ROLE_3D: Readonly<Partial<Record<SpeakerRole, SpeakerPlacement3d>>> = {
  FL: { position: [-1.52, 0.94, -1.56], form: 'monitor', label: 'Left Channel' },
  FR: { position: [1.52, 0.94, -1.56], form: 'monitor', label: 'Right Channel' },
};

export function resolveRolePlacement3d(
  role: SpeakerRole,
  isStereoPair: boolean,
): SpeakerPlacement3d {
  if (isStereoPair && STEREO_PAIR_ROLE_3D[role]) {
    return STEREO_PAIR_ROLE_3D[role]!;
  }
  return SURROUND_ROLE_3D[role];
}

export function isStereoPairRoles(roles: readonly SpeakerRole[]): boolean {
  return roles.length === 2 && roles.includes('FL') && roles.includes('FR');
}

export function hasOverheadRoles(roles: readonly SpeakerRole[]): boolean {
  return roles.some((r) => SURROUND_ROLE_3D[r].isOverhead);
}

export function getStageCameraPreset(
  preset: StageCameraPresetId,
  isStereoPair: boolean,
  hasHeight: boolean,
): OrbitPreset {
  if (preset === 'top') {
    return {
      azimuth: 0,
      polar: 0.22,
      radius: isStereoPair ? 5.2 : 7.0,
      target: [0, 0.35, isStereoPair ? -0.42 : -0.04],
    };
  }
  if (preset === 'front') {
    return {
      azimuth: 0,
      polar: 1.32,
      radius: isStereoPair ? 4.45 : 6.2,
      target: [0, hasHeight ? 1.02 : 0.72, isStereoPair ? -0.78 : -0.22],
    };
  }
  return {
    azimuth: isStereoPair ? 0.3 : 0.46,
    polar: isStereoPair ? 1.04 : hasHeight ? 0.95 : 1.02,
    radius: isStereoPair ? 4.85 : hasHeight ? 6.8 : 6.3,
    target: [0, hasHeight ? 0.85 : 0.58, isStereoPair ? -0.5 : -0.1],
  };
}

export function inferDeviceSpeakerForm(
  category: PhysicalMediaDevice['category'] | 'camera' | 'hub',
  device?: Pick<
    PhysicalMediaDevice,
    'name' | 'category' | 'manufacturer' | 'model' | 'preferredProtocol' | 'endpoints'
  >,
  profile?: DeviceAudioProfile,
): SpeakerFormFactor {
  if (device) {
    const cap = resolveDeviceChannelCapability(device, profile);
    if (device.category === 'subwoofer') return 'subwoofer';
    if (cap.isSmartMonoSilhouette) return 'pod';
    if (device.category === 'tv' || device.category === 'soundbar') return 'soundbar';
    if (device.category === 'receiver') return 'tower';
    if (device.category === 'hub' || device.category === 'camera') return 'hub';
    if (cap.effectiveMode === 'mono' && device.category === 'speaker') return 'pod';
    return 'monitor';
  }
  switch (category) {
    case 'subwoofer':
      return 'subwoofer';
    case 'tv':
    case 'soundbar':
      return 'soundbar';
    case 'receiver':
      return 'tower';
    case 'hub':
    case 'camera':
      return 'hub';
    default:
      return 'monitor';
  }
}

/**
 * Picks the most realistic 3D speaker silhouette for a given spatial role and assigned device:
 * e.g., a HomePod/Google Nest assigned to SL renders as a compact fabric smart pod on a stand,
 * while a TV/soundbar assigned to FC renders as a sleek low-profile soundbar on the front console.
 */
export function resolveSpeakerFormForRole(
  role: SpeakerRole,
  isStereoPair: boolean,
  device?: PhysicalMediaDevice,
  profile?: DeviceAudioProfile,
): { readonly form: SpeakerFormFactor; readonly position: readonly [number, number, number] } {
  const base = resolveRolePlacement3d(role, isStereoPair);
  if (role === 'LFE') return { form: 'subwoofer', position: base.position };
  if (base.isOverhead) return { form: 'height', position: base.position };
  if (!device) return { form: base.form, position: base.position };

  const devForm = inferDeviceSpeakerForm(device.category, device, profile);
  if (role === 'FC') {
    const form = devForm === 'soundbar' ? 'soundbar' : devForm === 'pod' ? 'pod' : 'center';
    return {
      form,
      position: [base.position[0], form === 'pod' ? 0.62 : base.position[1], base.position[2]],
    };
  }
  if (devForm === 'tower') {
    return {
      form: 'tower',
      position: [base.position[0], 0.58, base.position[2]],
    };
  }
  if (devForm === 'pod') {
    return {
      form: 'pod',
      position: [base.position[0], 0.88, base.position[2]],
    };
  }
  if (devForm === 'hub') {
    return {
      form: 'hub',
      position: [base.position[0], 0.84, base.position[2]],
    };
  }
  // Never place a wide soundbar sideways on a left/right surround stand; keep monitors realistic.
  const safeForm: SpeakerFormFactor = devForm === 'soundbar' ? 'monitor' : devForm;
  return { form: safeForm, position: base.position };
}

export interface OverviewSpeakerSlot {
  readonly id: string;
  readonly name: string;
  readonly form: SpeakerFormFactor;
  readonly position: readonly [number, number, number];
  readonly active: boolean;
  readonly selected: boolean;
}

/**
 * Arranges speaker slots cleanly with width-aware angular spacing so wide forms (like soundbars)
 * never intersect neighboring speakers.
 */
export function buildOverviewSpeakerSlots(
  items: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly form: SpeakerFormFactor;
    readonly active: boolean;
    readonly selected: boolean;
  }>,
  intercomMode: boolean,
): readonly OverviewSpeakerSlot[] {
  const visible = items.slice(0, 6);
  const count = visible.length;
  if (count === 0) return [];

  if (intercomMode) {
    const ringRadius = count <= 4 ? 1.95 : 2.35;
    return visible.map((item, idx) => {
      const angle = (idx / count) * Math.PI * 2 - Math.PI * 0.5;
      const y = item.form === 'tower' ? 0.58 : item.form === 'soundbar' ? 0.52 : 0.86;
      return {
        ...item,
        position: [Math.sin(angle) * ringRadius, y, -Math.cos(angle) * ringRadius],
      };
    });
  }

  if (count === 1) {
    const only = visible[0]!;
    return [
      {
        ...only,
        position: [0, only.form === 'tower' ? 0.58 : only.form === 'soundbar' ? 0.54 : 0.88, -1.25],
      },
    ];
  }

  const weights = visible.map((v) =>
    v.form === 'soundbar' ? 1.55 : v.form === 'subwoofer' ? 1.15 : 1,
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const spanRad = Math.min(Math.PI * 0.88, Math.max(0.75, totalWeight * 0.38));
  const radius = Math.max(2.1, totalWeight * 0.46);
  let cursor = 0;

  return visible.map((item, idx) => {
    const w = weights[idx]!;
    const center = (cursor + w * 0.5) / totalWeight;
    cursor += w;
    const angle = (center - 0.5) * spanRad;
    const y =
      item.form === 'tower'
        ? 0.58
        : item.form === 'subwoofer'
          ? 0.3
          : item.form === 'soundbar'
            ? 0.54
            : 0.9;
    return {
      ...item,
      position: [Math.sin(angle) * radius, y, -Math.cos(angle) * radius + 0.45],
    };
  });
}
