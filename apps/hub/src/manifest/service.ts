/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  Inject,
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { UnknownElementException } from '@nestjs/core/errors/exceptions/unknown-element.exception.js';
import {
  buildCapabilityManifest,
  type CapabilityId,
  type CapabilityManifest,
  type CapabilityRuntimeReport,
  type HubHardware,
} from '@haus/core/capabilities';
import type { HubIdentity } from '@haus/core/pairing';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import { STATUS_SERVICE, type IStatusService } from '../status/status.controller.js';
import { detectHubHardware } from './hardware.js';
import { HUB_CAPABILITY_PROBES, type ProbeContext, type ProbeToken } from './probes.js';
import type { HubCapabilitySource } from '../capabilities/tokens.js';

export const HUB_CAPABILITY_OPTIONS = Symbol('HUB_CAPABILITY_OPTIONS');

export interface HubCapabilityOptions {
  readonly hardware?: HubHardware;
  readonly productModel?: string;
  /** How often to recompute and announce changes; 0 disables the timer. */
  readonly refreshMs?: number;
  /**
   * Capabilities the runtime profile leaves out (§9.1). They are reported `not-compiled` with
   * reason `profile` even if a provider happens to be mounted, so the guard refuses them.
   */
  readonly disabled?: readonly CapabilityId[];
}

/** Wire protocol versions a client can negotiate against. */
const HUB_PROTOCOLS = { capabilities: 1, live: 1, pairing: 1 } as const;
const API_VERSION = 1;
const DEFAULT_REFRESH_MS = 60_000;

interface IdentitySource {
  getIdentity(): HubIdentity;
}

@Injectable()
export class HubCapabilitiesService
  implements HubCapabilitySource, OnApplicationBootstrap, OnModuleDestroy
{
  private readonly hardware: HubHardware;
  private readonly productModel: string;
  private readonly refreshMs: number;
  private readonly disabled: readonly CapabilityId[];
  private firmwareVersion = '0.0.0';
  private current?: CapabilityManifest;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly modules: ModuleRef,
    @Optional() @Inject(LIVE_SERVICE) private readonly live?: LiveService,
    @Optional() @Inject(HUB_CAPABILITY_OPTIONS) options: HubCapabilityOptions = {},
  ) {
    this.hardware = options.hardware ?? detectHubHardware();
    this.productModel = options.productModel ?? (process.env.HAUS_PRODUCT_MODEL?.trim() || 'diy');
    this.refreshMs = options.refreshMs ?? DEFAULT_REFRESH_MS;
    this.disabled = options.disabled ?? [];
  }

  async onApplicationBootstrap(): Promise<void> {
    // StatusModule is not global; resolve it across the composition like the probes do.
    const status = this.probeContext().get<IStatusService>(STATUS_SERVICE);
    if (status) this.firmwareVersion = (await status.status()).version;
    this.current = this.compute();
    if (this.refreshMs > 0) {
      this.timer = setInterval(() => this.refresh(), this.refreshMs);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  manifest(): CapabilityManifest {
    this.current ??= this.compute();
    return this.current;
  }

  /** Recompute; announce on the live channel when the revision moved. */
  refresh(): CapabilityManifest {
    const next = this.compute();
    const changed = this.current !== undefined && this.current.revision !== next.revision;
    this.current = next;
    if (changed) this.live?.publish('capabilities');
    return next;
  }

  private compute(): CapabilityManifest {
    const context = this.probeContext();
    const runtime: Partial<Record<CapabilityId, CapabilityRuntimeReport>> = {};
    for (const [id, probe] of Object.entries(HUB_CAPABILITY_PROBES)) {
      const report = probe?.(context);
      if (report) runtime[id as CapabilityId] = report;
    }
    for (const id of this.disabled) runtime[id] = { state: 'not-compiled', reason: 'profile' };
    const identity = context.get<IdentitySource>(HUB_AUTH_SERVICE)?.getIdentity();
    return buildCapabilityManifest({
      hub: {
        hubId: identity?.hubId ?? 'unpaired',
        productModel: this.productModel,
        firmwareVersion: this.firmwareVersion,
        apiVersion: API_VERSION,
        protocols: HUB_PROTOCOLS,
      },
      hardware: this.hardware,
      runtime,
    });
  }

  private probeContext(): ProbeContext {
    const modules = this.modules;
    function get<T>(token: ProbeToken): T | undefined {
      try {
        return modules.get<T, T>(token, { strict: false });
      } catch (error) {
        // Absent providers are expected: this Hub composition does not mount that domain.
        if (error instanceof UnknownElementException) return undefined;
        throw error;
      }
    }
    return { has: (token) => get<unknown>(token) !== undefined, get };
  }
}
