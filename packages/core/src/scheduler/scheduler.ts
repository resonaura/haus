/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { AdaptivePollingController } from './polling.js';
import type { UnifiedDeviceStateCache } from './state-cache.js';
import type {
  DemandLease,
  LaneBudgetConfig,
  PollingTargetConfig,
  PollingTier,
  QueuedCommandSpec,
  SchedulerStats,
  SchedulerTask,
  SubscriptionRecord,
  TransportLane,
} from './types.js';

const ALL_LANES: readonly TransportLane[] = [
  'lan',
  'cloud',
  'matter',
  'hap',
  'mqtt',
  'ble_hosted',
  'discovery',
];

const DEFAULT_LANE_BUDGETS: Readonly<Record<TransportLane, LaneBudgetConfig>> = {
  lan: { maxConcurrency: 8, maxQueueDepth: 256, minSpacingMs: 5 },
  cloud: { maxConcurrency: 4, maxQueueDepth: 128, minSpacingMs: 25 },
  matter: { maxConcurrency: 4, maxQueueDepth: 128, minSpacingMs: 10 },
  hap: { maxConcurrency: 4, maxQueueDepth: 128, minSpacingMs: 10 },
  mqtt: { maxConcurrency: 6, maxQueueDepth: 256, minSpacingMs: 5 },
  ble_hosted: { maxConcurrency: 2, maxQueueDepth: 64, minSpacingMs: 20 },
  discovery: { maxConcurrency: 2, maxQueueDepth: 64, minSpacingMs: 15 },
};

interface QueuedEntry<T = unknown> {
  readonly task: SchedulerTask;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

interface MutableSubscription extends SubscriptionRecord {
  status: SubscriptionRecord['status'];
  lastEventAtMs: number;
  lastRenewedAtMs: number;
  lastSequence?: number;
  consecutiveMisses: number;
}

export interface RefreshOptions {
  readonly endpointId: string;
  readonly integrationId: string;
  readonly lane: TransportLane;
  readonly consumerId: string;
  readonly maxStalenessMs?: number;
  readonly safetyCritical?: boolean;
  readonly fetcher: (signal: AbortSignal) => Promise<Readonly<Record<string, unknown>> | void>;
}

export class HausNetworkScheduler {
  private readonly now: () => number;
  private readonly stateCache?: UnifiedDeviceStateCache;
  private readonly laneBudgets: Record<TransportLane, LaneBudgetConfig>;
  private readonly maxPerDeviceInFlight: number;
  private readonly maxPerIntegrationQueued: number;
  private readonly ageingStepMs: number;

  private readonly laneQueues = new Map<TransportLane, Array<QueuedEntry>>();
  private readonly laneActive = new Map<TransportLane, number>();
  private readonly laneLastDispatchedAt = new Map<TransportLane, number>();
  private readonly inFlightCoalesced = new Map<string, Promise<unknown>>();
  private readonly deviceInFlight = new Map<string, number>();

  private readonly demands = new Map<string, DemandLease[]>();
  private readonly subscriptions = new Map<string, MutableSubscription>();
  private readonly polling = new AdaptivePollingController({
    now: () => this.now(),
    isWanOnline: () => this.wanOnline,
    hasHealthyPushSubscription: (endpointId) => this.hasHealthyPushSubscription(endpointId),
    getRequiredStalenessMs: (endpointId) => this.getRequiredStalenessMs(endpointId),
    hasSafetyDemand: (endpointId) =>
      Boolean(this.demands.get(endpointId)?.some((d) => d.safetyCritical)),
  });
  private readonly executedPerLane: Record<TransportLane, number> = {
    lan: 0,
    cloud: 0,
    matter: 0,
    hap: 0,
    mqtt: 0,
    ble_hosted: 0,
    discovery: 0,
  };

  private wanOnline = true;
  private stats = {
    enqueued: 0,
    executed: 0,
    coalescedInFlight: 0,
    rejectedQuota: 0,
    shedBackpressure: 0,
    expiredTtl: 0,
    timeouts: 0,
    retriesScheduled: 0,
  };

  constructor(options?: {
    now?: () => number;
    stateCache?: UnifiedDeviceStateCache;
    laneBudgets?: Partial<Record<TransportLane, Partial<LaneBudgetConfig>>>;
    maxPerDeviceInFlight?: number;
    maxPerIntegrationQueued?: number;
    ageingStepMs?: number;
  }) {
    this.now = options?.now ?? (() => Date.now());
    this.stateCache = options?.stateCache;
    this.maxPerDeviceInFlight = Math.max(1, options?.maxPerDeviceInFlight ?? 3);
    this.maxPerIntegrationQueued = Math.max(8, options?.maxPerIntegrationQueued ?? 128);
    this.ageingStepMs = Math.max(250, options?.ageingStepMs ?? 2_000);

    const budgets = {} as Record<TransportLane, LaneBudgetConfig>;
    for (const lane of ALL_LANES) {
      budgets[lane] = { ...DEFAULT_LANE_BUDGETS[lane], ...options?.laneBudgets?.[lane] };
      this.laneQueues.set(lane, []);
      this.laneActive.set(lane, 0);
      this.laneLastDispatchedAt.set(lane, 0);
    }
    this.laneBudgets = budgets;
  }

  setWanOnline(online: boolean): void {
    this.wanOnline = online;
  }

  isWanOnline(): boolean {
    return this.wanOnline;
  }

  enqueue<T = unknown>(task: SchedulerTask): Promise<T> {
    if (task.lane === 'cloud' && !this.wanOnline && task.kind === 'poll') {
      this.stats.shedBackpressure += 1;
      return Promise.reject(new Error('cloud_suspended_wan_offline'));
    }

    const nowMs = this.now();
    if (task.ttlMs !== undefined && nowMs - task.createdAtMs > task.ttlMs) {
      this.stats.expiredTtl += 1;
      return Promise.reject(new Error('scheduler_task_ttl_expired'));
    }

    if (task.coalesceKey) {
      const existing = this.inFlightCoalesced.get(task.coalesceKey);
      if (existing) {
        this.stats.coalescedInFlight += 1;
        return existing as Promise<T>;
      }
    }

    const queue = this.laneQueues.get(task.lane)!;
    const budget = this.laneBudgets[task.lane];

    const integrationCount = queue.filter(
      (q) => q.task.integrationId === task.integrationId,
    ).length;
    if (integrationCount >= this.maxPerIntegrationQueued && task.priority > 2) {
      this.stats.rejectedQuota += 1;
      return Promise.reject(new Error(`integration_quota_exceeded:${task.integrationId}`));
    }

    if (queue.length >= budget.maxQueueDepth) {
      const shedIdx = this.findLowestPriorityIndex(queue);
      const candidate = shedIdx >= 0 ? queue[shedIdx] : undefined;
      if (!candidate || candidate.task.priority <= task.priority || candidate.task.criticalSafety) {
        this.stats.shedBackpressure += 1;
        return Promise.reject(new Error(`lane_backpressure:${task.lane}`));
      }
      queue.splice(shedIdx, 1);
      this.stats.shedBackpressure += 1;
      candidate.reject(new Error(`shed_for_higher_priority:${task.priority}`));
    }

    this.stats.enqueued += 1;
    const promise = new Promise<T>((resolve, reject) => {
      queue.push({ task, resolve: resolve as (v: unknown) => void, reject });
    });

    if (task.coalesceKey) {
      this.inFlightCoalesced.set(task.coalesceKey, promise);
      void promise.finally(() => {
        if (this.inFlightCoalesced.get(task.coalesceKey!) === promise) {
          this.inFlightCoalesced.delete(task.coalesceKey!);
        }
      });
    }

    this.pumpLane(task.lane);
    return promise;
  }

  private findLowestPriorityIndex(queue: readonly QueuedEntry[]): number {
    let worstIdx = -1;
    let worstPriority = -1;
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i]!;
      if (item.task.criticalSafety) continue;
      if (item.task.priority > worstPriority) {
        worstPriority = item.task.priority;
        worstIdx = i;
      }
    }
    return worstIdx;
  }

  private pickNextEntry(queue: QueuedEntry[], nowMs: number): QueuedEntry | undefined {
    if (queue.length === 0) return undefined;
    let bestIdx = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i]!;
      const t = entry.task;
      if (
        t.endpointId &&
        (this.deviceInFlight.get(t.endpointId) ?? 0) >= this.maxPerDeviceInFlight
      ) {
        continue;
      }
      const ageSteps = Math.floor(Math.max(0, nowMs - t.createdAtMs) / this.ageingStepMs);
      const effectivePriority = Math.max(1, t.priority - Math.min(3, ageSteps));
      const deadlinePenalty =
        t.deadlineMs !== undefined ? Math.max(0, t.deadlineMs - nowMs) / 10_000 : 10;
      const score = effectivePriority * 100 + deadlinePenalty;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) return undefined;
    return queue.splice(bestIdx, 1)[0];
  }

  private pumpLane(lane: TransportLane): void {
    const queue = this.laneQueues.get(lane)!;
    const budget = this.laneBudgets[lane];
    let active = this.laneActive.get(lane) ?? 0;

    while (active < budget.maxConcurrency && queue.length > 0) {
      const nowMs = this.now();
      const next = this.pickNextEntry(queue, nowMs);
      if (!next) break;

      if (next.task.ttlMs !== undefined && nowMs - next.task.createdAtMs > next.task.ttlMs) {
        this.stats.expiredTtl += 1;
        next.reject(new Error('scheduler_task_ttl_expired'));
        continue;
      }

      active += 1;
      this.laneActive.set(lane, active);
      this.laneLastDispatchedAt.set(lane, nowMs);
      if (next.task.endpointId) {
        this.deviceInFlight.set(
          next.task.endpointId,
          (this.deviceInFlight.get(next.task.endpointId) ?? 0) + 1,
        );
      }

      this.runEntry(lane, next);
    }
  }

  private runEntry(lane: TransportLane, entry: QueuedEntry): void {
    const { task, resolve, reject } = entry;
    const ctrl = new AbortController();
    const timeoutMs = task.timeoutMs ?? (lane === 'cloud' ? 10_000 : 3_500);
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            this.stats.timeouts += 1;
            ctrl.abort(new Error('scheduler_task_timeout'));
          }, timeoutMs)
        : undefined;

    Promise.resolve()
      .then(() => task.run(ctrl.signal))
      .then(
        (result) => {
          this.stats.executed += 1;
          this.executedPerLane[lane] += 1;
          resolve(result);
        },
        (err) => {
          reject(err);
        },
      )
      .finally(() => {
        if (timer) clearTimeout(timer);
        this.laneActive.set(lane, Math.max(0, (this.laneActive.get(lane) ?? 1) - 1));
        if (task.endpointId) {
          const cur = (this.deviceInFlight.get(task.endpointId) ?? 1) - 1;
          if (cur <= 0) this.deviceInFlight.delete(task.endpointId);
          else this.deviceInFlight.set(task.endpointId, cur);
        }
        this.pumpLane(lane);
      });
  }

  /** Demand lease registration for UI, automation, dashboard, or cluster consumers. */
  registerDemand(lease: Omit<DemandLease, 'registeredAtMs'>): void {
    const nowMs = this.now();
    const list = this.demands.get(lease.endpointId) ?? [];
    const filtered = list.filter((item) => item.consumerId !== lease.consumerId);
    filtered.push({ ...lease, registeredAtMs: nowMs });
    this.demands.set(lease.endpointId, filtered);
  }

  releaseDemand(endpointId: string, consumerId: string): void {
    const list = this.demands.get(endpointId);
    if (!list) return;
    const next = list.filter((item) => item.consumerId !== consumerId);
    if (next.length === 0) this.demands.delete(endpointId);
    else this.demands.set(endpointId, next);
  }

  getRequiredStalenessMs(endpointId: string): number | undefined {
    const list = this.demands.get(endpointId);
    if (!list || list.length === 0) return undefined;
    let minMs = Number.POSITIVE_INFINITY;
    for (const item of list) {
      if (item.maxStalenessMs < minMs) minMs = item.maxStalenessMs;
    }
    return Number.isFinite(minMs) ? minMs : undefined;
  }

  /** Single-flight demand-aware refresh across all consumers with fresh-cache bypass. */
  async requestStateRefresh(options: RefreshOptions): Promise<{
    readonly source: 'cache' | 'network';
    readonly state: Readonly<Record<string, unknown>>;
  }> {
    const maxStalenessMs =
      options.maxStalenessMs ?? this.getRequiredStalenessMs(options.endpointId) ?? 5_000;

    if (this.stateCache && !this.stateCache.isEndpointStale(options.endpointId, maxStalenessMs)) {
      return {
        source: 'cache',
        state: this.stateCache.getReportedState(options.endpointId),
      };
    }

    const result = await this.enqueue<Readonly<Record<string, unknown>> | void>({
      id: `refresh:${options.endpointId}:${this.now()}`,
      kind: 'reconcile',
      lane: options.lane,
      priority: options.safetyCritical ? 1 : 4,
      integrationId: options.integrationId,
      endpointId: options.endpointId,
      coalesceKey: `refresh:${options.lane}:${options.endpointId}`,
      createdAtMs: this.now(),
      criticalSafety: options.safetyCritical,
      run: async (signal) => {
        const fetched = await options.fetcher(signal);
        if (fetched && this.stateCache) {
          this.stateCache.applyReported(options.endpointId, fetched, { source: 'poll' });
        }
        return fetched ?? this.stateCache?.getReportedState(options.endpointId) ?? {};
      },
    });

    return {
      source: 'network',
      state: result ?? this.stateCache?.getReportedState(options.endpointId) ?? {},
    };
  }

  /** Subscription registry: active healthy push suppresses high-frequency polling. */
  registerSubscription(
    spec: Omit<
      SubscriptionRecord,
      'status' | 'lastEventAtMs' | 'lastRenewedAtMs' | 'consecutiveMisses'
    >,
  ): void {
    const nowMs = this.now();
    this.subscriptions.set(spec.subscriptionId, {
      ...spec,
      status: 'active',
      lastEventAtMs: nowMs,
      lastRenewedAtMs: nowMs,
      consecutiveMisses: 0,
    });
  }

  recordSubscriptionEvent(subscriptionId: string, seq?: number): 'accepted' | 'duplicate' {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub) return 'accepted';
    if (seq !== undefined && sub.lastSequence !== undefined && seq <= sub.lastSequence) {
      return 'duplicate';
    }
    const nowMs = this.now();
    sub.lastEventAtMs = nowMs;
    if (seq !== undefined) sub.lastSequence = seq;
    sub.status = 'active';
    sub.consecutiveMisses = 0;
    return 'accepted';
  }

  markSubscriptionDropped(subscriptionId: string): void {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub) return;
    sub.consecutiveMisses += 1;
    sub.status = 'fallback_polling';
  }

  hasHealthyPushSubscription(endpointId: string): boolean {
    const nowMs = this.now();
    for (const sub of this.subscriptions.values()) {
      if (sub.endpointId === endpointId && sub.status === 'active') {
        if (nowMs - sub.lastRenewedAtMs <= sub.ttlMs) return true;
        sub.status = 'expiring';
      }
    }
    return false;
  }

  getSubscriptionsDueForRenewal(): readonly SubscriptionRecord[] {
    const nowMs = this.now();
    const due: SubscriptionRecord[] = [];
    for (const sub of this.subscriptions.values()) {
      if (sub.status === 'stopped') continue;
      if (nowMs - sub.lastRenewedAtMs >= Math.max(1_000, sub.ttlMs - sub.renewBeforeMs)) {
        due.push({ ...sub });
      }
    }
    return due;
  }

  /** Adaptive Polling Engine & Command Coalescing (delegated to AdaptivePollingController) */
  registerPollingTarget(config: PollingTargetConfig): void {
    this.polling.registerTarget(config);
  }

  notifyCommandSent(endpointId: string): void {
    this.polling.notifyCommandSent(endpointId);
  }

  notifyUiInteraction(endpointId: string): void {
    this.polling.notifyUiInteraction(endpointId);
  }

  recordPollOutcome(targetId: string, ok: boolean, stateChanged = false): number {
    return this.polling.recordOutcome(targetId, ok, stateChanged);
  }

  computeNextPollIntervalMs(targetId: string): number {
    return this.polling.computeIntervalMs(targetId);
  }

  getPollingTargetTier(targetId: string): PollingTier | undefined {
    return this.polling.getTier(targetId);
  }

  getDuePollingTargets(): readonly PollingTargetConfig[] {
    return this.polling.getDueTargets();
  }

  enqueueCommandIntent(cmd: QueuedCommandSpec): {
    readonly coalescedCount: number;
    readonly depth: number;
  } {
    return this.polling.enqueueCommandIntent(cmd);
  }

  drainCommandsForEndpoint(endpointId: string): {
    readonly ready: readonly QueuedCommandSpec[];
    readonly expired: readonly QueuedCommandSpec[];
  } {
    const res = this.polling.drainCommandsForEndpoint(endpointId);
    this.stats.expiredTtl += res.expired.length;
    return res;
  }

  getStats(): SchedulerStats {
    const perLaneQueueDepth = {} as Record<TransportLane, number>;
    const perLaneActive = {} as Record<TransportLane, number>;
    for (const lane of ALL_LANES) {
      perLaneQueueDepth[lane] = this.laneQueues.get(lane)?.length ?? 0;
      perLaneActive[lane] = this.laneActive.get(lane) ?? 0;
    }
    return {
      ...this.stats,
      perLaneExecuted: { ...this.executedPerLane },
      perLaneQueueDepth,
      perLaneActive,
    };
  }
}
