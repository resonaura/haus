/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Inject, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import { sanitizeMediaCalibrations, type ExtendedCalibrationProfile } from '@haus/core/media';
import { LIVE_SERVICE } from '../../live/tokens.js';
import type { LiveService } from '../../live/types.js';
import {
  PREFERENCES_SERVICE,
  type IPreferencesService,
} from '../../preferences/preferences.controller.js';
import { HubBluetoothService } from '../bluetooth.service.js';
import { HUB_MEDIA_SERVICE, type HubMediaService } from '../media.service.js';
import { CalibrationSessionCoordinator } from './session.js';

@Injectable()
export class HubCalibrationService implements OnModuleDestroy {
  readonly coordinator: CalibrationSessionCoordinator;

  constructor(
    @Optional() @Inject(HUB_MEDIA_SERVICE) private readonly mediaService?: HubMediaService,
    @Optional()
    @Inject(HubBluetoothService)
    private readonly bluetoothService?: HubBluetoothService,
    @Optional() @Inject(PREFERENCES_SERVICE) private readonly preferences?: IPreferencesService,
    @Optional() @Inject(LIVE_SERVICE) private readonly liveService?: LiveService,
  ) {
    this.coordinator = new CalibrationSessionCoordinator({
      emitCalibrationChirp: async ({ routeId, target, chirpPcm, sampleRate }) => {
        if (!this.mediaService) return;
        await this.mediaService.emitCalibrationChirp(target, chirpPcm, sampleRate, routeId);
      },
      applyCompensation: async ({ routeId, compensationByEndpointId }) => {
        if (!routeId || !this.mediaService) return;
        this.mediaService
          .getRouteExecutionHandle(routeId)
          ?.applyCalibratedCompensations(compensationByEndpointId);
      },
      saveCalibrationProfile: async (profile: ExtendedCalibrationProfile) => {
        this.bluetoothService?.registerExtendedCalibrationProfile(profile);
        if (this.preferences) {
          // Patch the validated top-level `mediaCalibrations` preference key with optimistic retry.
          for (let attempt = 0; attempt < 3; attempt++) {
            const snap = await this.preferences.get().catch(() => undefined);
            if (!snap) break;
            const existing = sanitizeMediaCalibrations(snap.value?.mediaCalibrations);
            const res = await this.preferences
              .patch(snap.revision, {
                mediaCalibrations: {
                  ...existing,
                  [profile.id]: {
                    id: profile.id,
                    physicalDeviceId: profile.physicalDeviceId,
                    endpointId: profile.endpointId,
                    protocol: profile.protocol,
                    executionNodeId: profile.hubId,
                    measuredLatencyMs: profile.measuredTotalLatencyMs,
                    manualOffsetMs: profile.manualOffsetMs,
                    gainTrimDb: profile.roomCorrection?.gainTrimDb ?? 0,
                    acousticDelayMs: 0,
                    calibratedVia: 'microphone-assisted',
                    calibratedAt: profile.calibratedAt,
                    routeFingerprint: profile.contextKey,
                  },
                },
              })
              .catch(() => undefined);
            if (res && !res.conflict) break;
          }
        }
        this.liveService?.publish('media');
      },
    });
  }

  onModuleDestroy(): void {
    this.coordinator.dispose();
  }
}
