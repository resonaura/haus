/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { ConflictException, Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import type { DiscoveredCandidate, DiscoveryAdmission, DiscoveryAdmissionError } from '@haus/core';
import {
  admitCameraWorkload,
  cameraEvidenceFromDiscovery,
  type CapabilityManifest,
} from '@haus/core/capabilities';
import { HUB_CAPABILITIES, type HubCapabilitySource } from '../capabilities/tokens.js';
import { CommissioningService } from './service.js';

/**
 * Camera refusal for a discovered candidate (Phase 78 §51): a Hub that cannot serve
 * `camera.live` itself never adds a device whose protocol facts identify a camera, and points to
 * the cluster Hub that can. Without a manifest (isolated compositions) everything is admitted.
 */
export function cameraDiscoveryRefusal(
  manifest: Pick<CapabilityManifest, 'capabilities'> | undefined,
  candidate: Pick<DiscoveredCandidate, 'details'>,
): DiscoveryAdmission | undefined {
  if (!manifest) return undefined;
  const admission = admitCameraWorkload(manifest, cameraEvidenceFromDiscovery(candidate));
  if (admission.admitted) return undefined;
  return {
    status: 'refused',
    reason: admission.reason,
    signals: admission.classification.signals,
    ...(admission.delegateTo ? { delegateTo: admission.delegateTo } : {}),
  };
}

/** Typed 409 for a flow or session that targets a refused candidate. */
export function admissionConflict(err: DiscoveryAdmissionError): ConflictException {
  return new ConflictException({ error: err.message, ...err.admission });
}

/** Installs the camera admission policy on this Hub's discovery registry. */
@Injectable()
export class CameraAdmissionService implements OnModuleInit {
  constructor(
    @Inject(CommissioningService) private readonly commissioning: CommissioningService,
    @Optional() @Inject(HUB_CAPABILITIES) private readonly capabilities?: HubCapabilitySource,
  ) {}

  onModuleInit(): void {
    this.commissioning.discovery.setAdmissionPolicy((candidate) =>
      cameraDiscoveryRefusal(this.capabilities?.manifest(), candidate),
    );
  }
}
