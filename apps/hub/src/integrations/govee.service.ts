/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 *
 * Production NestJS runtime service wiring HausGoveeCore + GoveeUdpLanTransport
 * into Haus Hub with lazy socket ownership and zero-loss legacy device migration.
 */

import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import {
  HausGoveeCore,
  type GoveeCommand,
  type GoveeCommandResult,
  type GoveeDeviceRecord,
  type GoveeMigrationReport,
  type HausDevice,
} from '@haus/core';
import { GoveeUdpLanTransport, type GoveeUdpLanOptions } from './govee-udp.js';

export const HAUS_GOVEE_SERVICE = Symbol('HAUS_GOVEE_SERVICE');
/** Optional Nest token for service options; without it the service uses its defaults. */
export const HAUS_GOVEE_OPTIONS = Symbol('HAUS_GOVEE_OPTIONS');

export interface HausGoveeServiceOptions {
  readonly apiKey?: string;
  readonly allowBle?: boolean;
  readonly lanOptions?: GoveeUdpLanOptions;
  readonly fetchFn?: typeof fetch;
}

@Injectable()
export class HausGoveeService implements OnModuleDestroy {
  private readonly lan: GoveeUdpLanTransport;
  private readonly core: HausGoveeCore;

  constructor(@Optional() @Inject(HAUS_GOVEE_OPTIONS) options: HausGoveeServiceOptions = {}) {
    this.lan = new GoveeUdpLanTransport(options.lanOptions);
    this.core = new HausGoveeCore({
      allowBle: options.allowBle ?? true,
      apiKey: options.apiKey ?? process.env.HAUS_GOVEE_API_KEY,
      fetchFn: options.fetchFn ?? globalThis.fetch.bind(globalThis),
      lan: this.lan,
    });
  }

  getCore(): HausGoveeCore {
    return this.core;
  }

  listDevices(): readonly GoveeDeviceRecord[] {
    return this.core.listDevices();
  }

  listHausDevices(): readonly HausDevice[] {
    return this.core.listDevices().map((d) => this.core.toHausDevice(d));
  }

  async discoverLan(): Promise<readonly GoveeDeviceRecord[]> {
    return await this.core.discoverLan();
  }

  async syncCloudDevices(): Promise<readonly GoveeDeviceRecord[]> {
    return await this.core.syncCloudDevices();
  }

  async executeCommand(deviceId: string, cmd: GoveeCommand): Promise<GoveeCommandResult> {
    return await this.core.executeCommand(deviceId, cmd);
  }

  migrateLegacyDevices(legacyDevices: readonly HausDevice[]): GoveeMigrationReport {
    return this.core.migrateLegacyDevices(legacyDevices);
  }

  async onModuleDestroy(): Promise<void> {
    await this.core.stop();
  }
}
