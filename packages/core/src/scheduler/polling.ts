/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  NON_COALESCIBLE_ACTIONS,
  SAFETY_CAPABILITIES,
  type PollingTargetConfig,
  type PollingTier,
  type QueuedCommandSpec,
} from './types.js';

interface MutablePollingState {
  readonly config: PollingTargetConfig;
  lastPolledAtMs: number;
  lastCommandAtMs: number;
  lastUiInteractionAtMs: number;
  lastStateChangeAtMs: number;
  consecutiveErrors: number;
  available: boolean;
  nextDueAtMs: number;
  tier: PollingTier;
}

export interface AdaptivePollingContext {
  readonly now: () => number;
  readonly isWanOnline: () => boolean;
  readonly hasHealthyPushSubscription: (endpointId: string) => boolean;
  readonly getRequiredStalenessMs: (endpointId: string) => number | undefined;
  readonly hasSafetyDemand: (endpointId: string) => boolean;
}

export class AdaptivePollingController {
  private readonly pollingTargets = new Map<string, MutablePollingState>();
  private readonly pendingCommands = new Map<string, QueuedCommandSpec[]>();

  constructor(private readonly ctx: AdaptivePollingContext) {}

  registerTarget(config: PollingTargetConfig): void {
    const nowMs = this.ctx.now();
    if (this.pollingTargets.has(config.targetId)) return;
    this.pollingTargets.set(config.targetId, {
      config,
      lastPolledAtMs: 0,
      lastCommandAtMs: 0,
      lastUiInteractionAtMs: 0,
      lastStateChangeAtMs: nowMs,
      consecutiveErrors: 0,
      available: true,
      nextDueAtMs: nowMs,
      tier: this.isSafetyTarget(config) ? 'critical_safety' : 'active_device',
    });
  }

  notifyCommandSent(endpointId: string): void {
    const nowMs = this.ctx.now();
    for (const target of this.pollingTargets.values()) {
      if (target.config.endpointId === endpointId) {
        target.lastCommandAtMs = nowMs;
        target.nextDueAtMs = Math.min(
          target.nextDueAtMs,
          nowMs + (target.config.postCommandMs ?? 350),
        );
      }
    }
  }

  notifyUiInteraction(endpointId: string): void {
    const nowMs = this.ctx.now();
    for (const target of this.pollingTargets.values()) {
      if (target.config.endpointId === endpointId) {
        target.lastUiInteractionAtMs = nowMs;
      }
    }
  }

  recordOutcome(targetId: string, ok: boolean, stateChanged = false): number {
    const target = this.pollingTargets.get(targetId);
    if (!target) return 30_000;
    const nowMs = this.ctx.now();
    target.lastPolledAtMs = nowMs;
    if (ok) {
      target.available = true;
      target.consecutiveErrors = 0;
      if (stateChanged) target.lastStateChangeAtMs = nowMs;
    } else {
      target.consecutiveErrors += 1;
      target.available = false;
    }
    const intervalMs = this.computeIntervalMs(targetId);
    target.nextDueAtMs = nowMs + intervalMs;
    return intervalMs;
  }

  computeIntervalMs(targetId: string): number {
    const target = this.pollingTargets.get(targetId);
    if (!target) return 30_000;
    const cfg = target.config;
    const nowMs = this.ctx.now();

    if (!target.available && target.consecutiveErrors > 0) {
      target.tier = 'unavailable_backoff';
      const base = cfg.activeDeviceMs ?? 5_000;
      const cap = cfg.maxBackoffMs ?? 300_000;
      return Math.min(cap, base * 2 ** Math.min(6, target.consecutiveErrors - 1));
    }

    if (this.ctx.hasHealthyPushSubscription(cfg.endpointId)) {
      target.tier = 'push_reconcile';
      return cfg.pushReconcileMs ?? (cfg.lane === 'cloud' ? 180_000 : 90_000);
    }

    if (target.lastCommandAtMs > 0 && nowMs - target.lastCommandAtMs <= 5_000) {
      target.tier = 'post_command';
      return cfg.postCommandMs ?? 350;
    }

    if (this.isSafetyTarget(cfg)) {
      target.tier = 'critical_safety';
      return cfg.activeDeviceMs ?? 2_000;
    }

    if (target.lastUiInteractionAtMs > 0 && nowMs - target.lastUiInteractionAtMs <= 30_000) {
      target.tier = 'active_ui';
      return cfg.activeUiMs ?? 1_500;
    }

    const activeWindowMs = cfg.batteryPowered ? 120_000 : 180_000;
    if (nowMs - target.lastStateChangeAtMs <= activeWindowMs) {
      target.tier = 'active_device';
      return cfg.activeDeviceMs ?? (cfg.lane === 'cloud' ? 15_000 : 8_000);
    }

    target.tier = 'idle_stable';
    const demanded = this.ctx.getRequiredStalenessMs(cfg.endpointId);
    const idleDefault = cfg.idleStableMs ?? (cfg.batteryPowered ? 120_000 : 45_000);
    return demanded !== undefined ? Math.min(idleDefault, Math.max(1_500, demanded)) : idleDefault;
  }

  getTier(targetId: string): PollingTier | undefined {
    return this.pollingTargets.get(targetId)?.tier;
  }

  getDueTargets(): readonly PollingTargetConfig[] {
    const nowMs = this.ctx.now();
    const wanOnline = this.ctx.isWanOnline();
    const due: PollingTargetConfig[] = [];
    for (const target of this.pollingTargets.values()) {
      if (target.config.lane === 'cloud' && !wanOnline) continue;
      if (target.nextDueAtMs <= nowMs) due.push(target.config);
    }
    return due;
  }

  enqueueCommandIntent(cmd: QueuedCommandSpec): {
    readonly coalescedCount: number;
    readonly depth: number;
  } {
    const list = this.pendingCommands.get(cmd.endpointId) ?? [];
    const barrier =
      Boolean(cmd.actionType && NON_COALESCIBLE_ACTIONS.has(cmd.actionType)) ||
      SAFETY_CAPABILITIES.has(cmd.capability) ||
      cmd.capability === 'lock';

    if (barrier) {
      list.push(cmd);
      this.pendingCommands.set(cmd.endpointId, list);
      return { coalescedCount: 0, depth: list.length };
    }

    let replaced = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const existing = list[i]!;
      const existingBarrier =
        Boolean(existing.actionType && NON_COALESCIBLE_ACTIONS.has(existing.actionType)) ||
        SAFETY_CAPABILITIES.has(existing.capability);
      if (existingBarrier) break;
      if (existing.capability === cmd.capability) {
        list.splice(i, 1);
        replaced += 1;
      }
    }

    list.push(cmd);
    this.pendingCommands.set(cmd.endpointId, list);
    return { coalescedCount: replaced, depth: list.length };
  }

  drainCommandsForEndpoint(endpointId: string): {
    readonly ready: readonly QueuedCommandSpec[];
    readonly expired: readonly QueuedCommandSpec[];
  } {
    const list = this.pendingCommands.get(endpointId);
    if (!list || list.length === 0) return { ready: [], expired: [] };
    this.pendingCommands.delete(endpointId);
    const nowMs = this.ctx.now();
    const ready: QueuedCommandSpec[] = [];
    const expired: QueuedCommandSpec[] = [];
    for (const item of list) {
      if (item.ttlMs !== undefined && nowMs - item.enqueuedAtMs > item.ttlMs) {
        expired.push(item);
      } else {
        ready.push(item);
      }
    }
    return { ready, expired };
  }

  private isSafetyTarget(cfg: PollingTargetConfig): boolean {
    if (cfg.safetyCritical) return true;
    if (cfg.capabilityHint && SAFETY_CAPABILITIES.has(cfg.capabilityHint)) return true;
    return this.ctx.hasSafetyDemand(cfg.endpointId);
  }
}
