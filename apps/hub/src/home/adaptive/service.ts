/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  computeCircadianTarget,
  HAUS_ADAPTIVE_COMMAND_TAG,
  shouldTriggerManualOverride,
  type AdaptiveLightingConfig,
  type KelvinBounds,
} from '@haus/core/optimistic';
import type { StandaloneHomePersistence } from '../home.persistence.js';

export interface AdaptiveLightingEngineDeps {
  readonly persistence: Pick<StandaloneHomePersistence, 'save' | 'remove'>;
  readonly resolveEndpointId: (ref: string) => string;
  readonly getEndpointBounds: (endpointId: string) => KelvinBounds | undefined;
  readonly getEndpointState: (endpointId: string) => Record<string, unknown> | undefined;
  readonly isEndpointOn: (endpointId: string) => boolean;
  readonly isEndpointAvailable: (endpointId: string) => boolean;
  readonly isNativeOwned: (endpointId: string) => boolean;
  readonly dispatchCommand: (
    endpointId: string,
    capability: string,
    command: string,
    parameters: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly publishAdaptiveChange?: (endpointId: string, config: AdaptiveLightingConfig) => void;
  readonly now?: () => Date;
  readonly tickMs?: number;
}

const DEFAULT_TICK_MS = 60_000;

/**
 * Owns Haus-managed circadian color temperature adjustments for tunable-white endpoints
 * when Native HA Adaptive Lighting does not already manage the target light.
 */
export class AdaptiveLightingEngine {
  private readonly configs = new Map<string, AdaptiveLightingConfig>();
  private readonly lastAppliedKelvin = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: AdaptiveLightingEngineDeps) {}

  hydrate(entries: ReadonlyArray<readonly [string, AdaptiveLightingConfig]>): void {
    this.configs.clear();
    this.lastAppliedKelvin.clear();
    for (const [rawId, config] of entries) {
      const endpointId = this.deps.resolveEndpointId(rawId);
      this.configs.set(endpointId, { ...config, managedBy: config.managedBy ?? 'haus' });
    }
    this.syncTimer();
  }

  getConfig(ref: string): AdaptiveLightingConfig | undefined {
    return this.configs.get(this.deps.resolveEndpointId(ref));
  }

  listConfigs(): Record<string, AdaptiveLightingConfig> {
    return Object.fromEntries([...this.configs.entries()].map(([id, cfg]) => [id, { ...cfg }]));
  }

  async setEnabled(
    ref: string,
    enabled: boolean,
    schedulePatch?: Omit<Partial<AdaptiveLightingConfig>, 'enabled' | 'managedBy'>,
  ): Promise<AdaptiveLightingConfig> {
    const endpointId = this.deps.resolveEndpointId(ref);
    if (this.deps.isNativeOwned(endpointId)) {
      throw new Error('adaptive_lighting_managed_natively');
    }
    const bounds = this.deps.getEndpointBounds(endpointId);
    if (!bounds) {
      throw new Error('adaptive_lighting_unsupported');
    }
    const nowMs = this.now().getTime();
    const existing = this.configs.get(endpointId);
    const next: AdaptiveLightingConfig = {
      ...existing,
      ...schedulePatch,
      enabled,
      managedBy: 'haus',
      manualOverride: false,
      updatedAt: nowMs,
    };
    this.configs.set(endpointId, next);
    if (!enabled) this.lastAppliedKelvin.delete(endpointId);
    await this.deps.persistence.save('adaptive_lighting', endpointId, next);
    this.deps.publishAdaptiveChange?.(endpointId, next);
    this.syncTimer();
    if (
      enabled &&
      this.deps.isEndpointAvailable(endpointId) &&
      this.deps.isEndpointOn(endpointId)
    ) {
      await this.reconcileEndpoint(endpointId, undefined, true);
    }
    return next;
  }

  async handleExternalCommand(
    ref: string,
    capability: string,
    command: string,
    parameters?: Record<string, unknown>,
  ): Promise<void> {
    const endpointId = this.deps.resolveEndpointId(ref);
    const config = this.configs.get(endpointId);
    if (!config || !config.enabled || config.managedBy !== 'haus') return;

    const tag =
      parameters && parameters[HAUS_ADAPTIVE_COMMAND_TAG] === true
        ? HAUS_ADAPTIVE_COMMAND_TAG
        : undefined;
    const intent =
      capability === 'color_temp' ||
      capability === 'color_temp_kelvin' ||
      capability === 'temperature'
        ? 'temperature'
        : capability === 'color' || capability === 'color_hsv'
          ? 'color'
          : capability === 'effect'
            ? 'effect'
            : capability === 'brightness'
              ? 'brightness'
              : capability === 'on_off' || capability === 'power' || command === 'turn_on'
                ? 'toggle'
                : undefined;

    const decision = shouldTriggerManualOverride({
      sourceTag: tag,
      intent,
    });
    if (decision === 'override' && !config.manualOverride) {
      const updated: AdaptiveLightingConfig = {
        ...config,
        manualOverride: true,
        manualOverrideAt: this.now().getTime(),
        updatedAt: this.now().getTime(),
      };
      this.configs.set(endpointId, updated);
      await this.deps.persistence.save('adaptive_lighting', endpointId, updated);
      this.deps.publishAdaptiveChange?.(endpointId, updated);
    }
  }

  async handleStateTransition(
    ref: string,
    previousState: Readonly<Record<string, unknown>> | undefined,
    nextState: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const endpointId = this.deps.resolveEndpointId(ref);
    const config = this.configs.get(endpointId);
    if (!config || !config.enabled || config.managedBy !== 'haus') return;

    const prevOn = previousState?.state === 'on' || previousState?.on_off === true;
    const nextOn = nextState.state === 'on' || nextState.on_off === true;
    const prevAvailable =
      previousState?.available !== false && previousState?.state !== 'unavailable';
    const nextAvailable = nextState.available !== false && nextState.state !== 'unavailable';

    if ((!prevOn && nextOn) || (!prevAvailable && nextAvailable && nextOn)) {
      if (config.manualOverride) {
        const cleared: AdaptiveLightingConfig = {
          ...config,
          manualOverride: false,
          manualOverrideAt: undefined,
          updatedAt: this.now().getTime(),
        };
        this.configs.set(endpointId, cleared);
        await this.deps.persistence.save('adaptive_lighting', endpointId, cleared);
        this.deps.publishAdaptiveChange?.(endpointId, cleared);
      }
      this.lastAppliedKelvin.delete(endpointId);
      await this.reconcileEndpoint(endpointId, undefined, true);
    }
  }

  async reconcileAll(now?: Date): Promise<number> {
    const at = now ?? this.now();
    let updatedCount = 0;
    for (const [endpointId, config] of this.configs) {
      if (!config.enabled || config.managedBy !== 'haus' || config.manualOverride) continue;
      if (await this.reconcileEndpoint(endpointId, at, false)) {
        updatedCount += 1;
      }
    }
    return updatedCount;
  }

  async reconcileEndpoint(ref: string, now?: Date, force = false): Promise<boolean> {
    const endpointId = this.deps.resolveEndpointId(ref);
    const config = this.configs.get(endpointId);
    if (!config || !config.enabled || config.managedBy !== 'haus' || config.manualOverride) {
      return false;
    }
    if (this.deps.isNativeOwned(endpointId)) return false;
    if (!this.deps.isEndpointAvailable(endpointId) || !this.deps.isEndpointOn(endpointId)) {
      return false;
    }
    const bounds = this.deps.getEndpointBounds(endpointId);
    if (!bounds) return false;

    const target = computeCircadianTarget(now ?? this.now(), config, bounds);
    const state = this.deps.getEndpointState(endpointId);
    const currentKelvin =
      typeof state?.color_temp_kelvin === 'number' && Number.isFinite(state.color_temp_kelvin)
        ? Math.round(state.color_temp_kelvin)
        : undefined;
    const lastSent = this.lastAppliedKelvin.get(endpointId);
    if (!force && (lastSent === target.kelvin || currentKelvin === target.kelvin)) {
      return false;
    }

    this.lastAppliedKelvin.set(endpointId, target.kelvin);
    await this.deps.dispatchCommand(endpointId, 'color_temp', 'set_color_temp', {
      kelvin: target.kelvin,
      color_temp_kelvin: target.kelvin,
      value: target.kelvin,
      [HAUS_ADAPTIVE_COMMAND_TAG]: true,
    });
    if (config.adaptBrightness && target.brightnessPct !== undefined) {
      await this.deps.dispatchCommand(endpointId, 'brightness', 'set_brightness', {
        brightness_pct: target.brightnessPct,
        value: target.brightnessPct,
        [HAUS_ADAPTIVE_COMMAND_TAG]: true,
      });
    }
    return true;
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private syncTimer(): void {
    const hasActive = [...this.configs.values()].some(
      (cfg) => cfg.enabled && cfg.managedBy === 'haus' && !cfg.manualOverride,
    );
    if (!hasActive) {
      this.dispose();
      return;
    }
    if (!this.timer) {
      const intervalMs = this.deps.tickMs ?? DEFAULT_TICK_MS;
      this.timer = setInterval(() => {
        void this.reconcileAll().catch(() => {});
      }, intervalMs);
      this.timer.unref();
    }
  }
}
