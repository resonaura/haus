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
  CAPABILITY_REGISTRY,
  type CapabilityId,
  type CapabilityManifest,
  type CapabilityProvider,
  type CapabilityRuntimeReport,
  type HubHardware,
} from '@haus/core/capabilities';
import type { HubIdentity } from '@haus/core/pairing';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import { CLUSTER_SERVICE, type IClusterService } from '../cluster/cluster.controller.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import type { LiveService } from '../live/types.js';
import { STATUS_SERVICE, type IStatusService } from '../status/status.controller.js';
import { detectHubHardware } from './hardware.js';
import { HUB_CAPABILITY_PROBES, type ProbeContext, type ProbeToken } from './probes.js';
import type { HubCapabilitySource } from '../capabilities/tokens.js';

export const HUB_CAPABILITY_OPTIONS = Symbol('HUB_CAPABILITY_OPTIONS');

const KNOWN_CAPABILITY_IDS = new Set<string>(CAPABILITY_REGISTRY.map((c) => c.id));

/** Maps `VALID_CLUSTER_ROLES` from `IClusterService.status().nodes` to canonical CapabilityIds. */
const CLUSTER_ROLE_CAPABILITIES: Readonly<Record<string, readonly CapabilityId[]>> = {
  stream: ['camera.discovery', 'camera.live', 'camera.talkback', 'camera.ai'],
  storage: ['camera.recording', 'camera.nvr', 'hub.cluster.storageProvider', 'hub.history'],
  radio: [
    'radio.bluetooth',
    'radio.zigbee',
    'radio.thread',
    'protocol.zigbee',
    'protocol.thread',
    'protocol.thread.borderRouter',
    'protocol.homekit.ble',
  ],
  bridge: ['protocol.homekit.bridge', 'protocol.matter.bridge', 'integration.kitsune.full'],
};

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
  /** Explicit delegated providers for testing or custom cluster directory wiring. */
  readonly delegatedProvider?: () => Partial<Record<CapabilityId, CapabilityProvider>>;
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
  private readonly delegatedProvider?: () => Partial<Record<CapabilityId, CapabilityProvider>>;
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
    this.delegatedProvider = options.delegatedProvider;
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
    const delegated = this.collectDelegatedProviders(context, identity?.hubId);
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
      ...(Object.keys(delegated).length > 0 ? { delegated } : {}),
    });
  }

  private collectDelegatedProviders(
    context: ProbeContext,
    selfHubId: string | undefined,
  ): Partial<Record<CapabilityId, CapabilityProvider>> {
    if (this.delegatedProvider) return this.delegatedProvider();
    const cluster = context.get<IClusterService>(CLUSTER_SERVICE);
    if (!cluster || typeof cluster.status !== 'function') return {};
    const status = cluster.status();
    const localIds = new Set<string>();
    if (selfHubId) localIds.add(selfHubId);
    if (status.selfHubId) localIds.add(status.selfHubId);

    const delegated: Partial<Record<CapabilityId, CapabilityProvider>> = {};
    for (const node of status.nodes ?? []) {
      const peerId = node.pairedNodeId ?? node.id;
      if (
        !peerId ||
        !node.enabled ||
        !node.online ||
        localIds.has(node.id) ||
        localIds.has(peerId)
      ) {
        continue;
      }
      for (const role of node.roles ?? []) {
        const mapped = CLUSTER_ROLE_CAPABILITIES[role.toLowerCase()];
        if (mapped) {
          for (const capId of mapped) {
            if (!delegated[capId]) delegated[capId] = { kind: 'cluster', id: peerId };
          }
        } else if (KNOWN_CAPABILITY_IDS.has(role)) {
          const capId = role as CapabilityId;
          if (!delegated[capId]) delegated[capId] = { kind: 'cluster', id: peerId };
        }
      }
    }
    return delegated;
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
