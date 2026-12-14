/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  classifyCameraWorkload,
  type CameraClassification,
  type CameraEvidence,
} from './camera.js';
import { admitWorkload } from './evaluate.js';
import type { CapabilityManifest } from './manifest.js';
import type { CapabilityId } from './registry.js';

/** The capability a camera workload needs on the Hub that would own it. */
export const CAMERA_WORKLOAD_CAPABILITY: CapabilityId = 'camera.live';

export type CameraAdmission =
  | { readonly admitted: true; readonly classification: CameraClassification }
  | {
      readonly admitted: false;
      readonly reason: 'camera_workload_unsupported';
      readonly classification: CameraClassification;
      /** Cluster Hub that serves cameras, when the manifest names exactly one. */
      readonly delegateTo?: string;
    };

/** Refuses camera workloads on a Hub that cannot serve `camera.live` itself (Nano, Mini, …). */
export function admitCameraWorkload(
  manifest: Pick<CapabilityManifest, 'capabilities'>,
  evidence: CameraEvidence,
): CameraAdmission {
  const classification = classifyCameraWorkload(evidence);
  if (!classification.camera) return { admitted: true, classification };
  const admission = admitWorkload(manifest, [CAMERA_WORKLOAD_CAPABILITY]);
  if (admission.admitted) return { admitted: true, classification };
  return {
    admitted: false,
    reason: 'camera_workload_unsupported',
    classification,
    ...(admission.delegateTo ? { delegateTo: admission.delegateTo } : {}),
  };
}
