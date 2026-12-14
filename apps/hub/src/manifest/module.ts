/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Global, Module, type DynamicModule } from '@nestjs/common';
import { CapabilitiesController } from './controller.js';
import { CapabilityGuard } from '../capabilities/guard.js';
import {
  HUB_CAPABILITY_OPTIONS,
  HubCapabilitiesService,
  type HubCapabilityOptions,
} from './service.js';
import { HUB_CAPABILITIES } from '../capabilities/tokens.js';

/**
 * Capability manifest for this Hub (Phase 78 §49–§50). Global so that guards on any domain
 * controller and the identity handshake can read it; it imports no domain module and discovers
 * mounted providers through the module graph instead.
 */
@Global()
@Module({})
export class CapabilitiesModule {
  static forRoot(options: HubCapabilityOptions = {}): DynamicModule {
    return {
      module: CapabilitiesModule,
      controllers: [CapabilitiesController],
      providers: [
        { provide: HUB_CAPABILITY_OPTIONS, useValue: options },
        HubCapabilitiesService,
        { provide: HUB_CAPABILITIES, useExisting: HubCapabilitiesService },
        CapabilityGuard,
      ],
      exports: [HUB_CAPABILITIES, CapabilityGuard],
    };
  }
}
