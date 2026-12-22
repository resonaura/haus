/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Module, type DynamicModule } from '@nestjs/common';
import { AssistModule } from '../assist/index.js';
import { CatalogController } from './catalog.controller.js';
import { CommissioningController } from './controller.js';
import { CommissioningCredentialsController } from './credentials.controller.js';
import { HubNetworkCredentialService } from './credentials.service.js';
import { HubIntegrationEntryService } from './entries.js';
import { LanDiscoveryService } from './lan/scanner.js';
import { ManagementController } from './management.controller.js';
import { CommissioningPlatformController } from './platform.controller.js';
import { HubRepairsService } from './repairs.js';
import { CommissioningService } from './service.js';
import { CameraAdmissionService } from './admission.js';
import { MatterHandoffController } from './matter-handoff.controller.js';
import { MatterHandoffService } from './matter-handoff.service.js';
import { HubNetworkDeviceService } from './network/service.js';
import { HubTuyaService } from './tuya/service.js';
import { HubUpdatesService } from './updates.js';
import { HaRuntimeUpdatesService } from './updates/ha-runtime.js';
import { VendorCommissioningController } from './vendor.controller.js';
import { VendorCommissioningService } from './vendor.service.js';
import { HaFlowBridgeService } from './ha-flow/bridge.service.js';
import { HaFlowDiscoverySyncService } from './ha-flow/discovery-sync.service.js';
import { HaFlowController, HaOAuthCallbackController } from './ha-flow/ha-flow.controller.js';

@Module({
  imports: [AssistModule],
  controllers: [
    CatalogController,
    HaFlowController,
    HaOAuthCallbackController,
    CommissioningController,
    CommissioningCredentialsController,
    CommissioningPlatformController,
    ManagementController,
    MatterHandoffController,
    VendorCommissioningController,
  ],
  providers: [
    CommissioningService,
    CameraAdmissionService,
    LanDiscoveryService,
    HubNetworkCredentialService,
    HubNetworkDeviceService,
    HubTuyaService,
    HubIntegrationEntryService,
    HaFlowBridgeService,
    HaFlowDiscoverySyncService,
    HubRepairsService,
    HubUpdatesService,
    HaRuntimeUpdatesService,
    MatterHandoffService,
    VendorCommissioningService,
  ],
  exports: [
    CommissioningService,
    LanDiscoveryService,
    HubNetworkCredentialService,
    HubNetworkDeviceService,
    HubTuyaService,
    HubIntegrationEntryService,
    HaFlowBridgeService,
    HaFlowDiscoverySyncService,
    HubRepairsService,
    HubUpdatesService,
    HaRuntimeUpdatesService,
    MatterHandoffService,
    VendorCommissioningService,
  ],
})
export class CommissioningModule {
  /**
   * The composition root passes KitsuneModule when the profile includes Kitsune; commissioning
   * then reports Kitsune compatibility diagnostics, and runs without them otherwise (§9.1).
   * Pass the same returned object to every importer so Nest mounts one instance.
   */
  static forRoot(imports: NonNullable<DynamicModule['imports']> = []): DynamicModule {
    return { module: CommissioningModule, imports };
  }
}
