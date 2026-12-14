/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Global, Module, type DynamicModule } from '@nestjs/common';
import { ClusterModule } from '../cluster/cluster.module.js';
import { HomeModule } from '../home/home.module.js';
import { LiveModule } from '../live/live.module.js';
import { PreferencesModule } from '../preferences/preferences.module.js';
import { MediaAirPlayPairingController } from './airplay/controller.js';
import { HubBluetoothService } from './bluetooth.service.js';
import { MediaCalibrationPublicController } from './calibration/public.controller.js';
import { HubCalibrationService } from './calibration/service.js';
import { MediaSyncAndBluetoothController } from './calibration/sync-bt.controller.js';
import { MediaClusterBridge } from './cluster-bridge.js';
import { MediaController } from './media.controller.js';
import { MediaPeerController } from './media-peer.controller.js';
import { HUB_MEDIA_SERVICE, HubMediaService } from './media.service.js';
import { NativeUplinkController } from './uplink/controller.js';
import { NativeUplinkService } from './uplink/service.js';

@Global()
@Module({
  imports: [PreferencesModule, LiveModule, HomeModule, ClusterModule],
  controllers: [
    NativeUplinkController,
    MediaController,
    MediaAirPlayPairingController,
    MediaPeerController,
    MediaSyncAndBluetoothController,
    MediaCalibrationPublicController,
  ],
  providers: [
    NativeUplinkService,
    MediaClusterBridge,
    HubMediaService,
    HubBluetoothService,
    HubCalibrationService,
    {
      provide: HUB_MEDIA_SERVICE,
      useExisting: HubMediaService,
    },
  ],
  exports: [
    NativeUplinkService,
    MediaClusterBridge,
    HubMediaService,
    HubBluetoothService,
    HubCalibrationService,
    HUB_MEDIA_SERVICE,
  ],
})
export class MediaModule {
  /**
   * The composition root passes CommissioningModule when the profile includes smart-home, so
   * media discovery can hand devices to commissioning; a media-only Hub runs without it (§9.1).
   */
  static forRoot(imports: NonNullable<DynamicModule['imports']> = []): DynamicModule {
    return { module: MediaModule, imports };
  }
}
