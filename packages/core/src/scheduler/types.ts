/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Priority classes aligned across Hub TypeScript runtime and C11 embedded core:
 * 1 = critical safety alerts, locks, physical button presses
 * 2 = interactive local user commands
 * 3 = direct active state change propagation
 * 4 = automation & active UI refresh
 * 5 = subscription maintenance & post-reconnect confirmation
 * 6 = active device polling & state reconciliation
 * 7 = slow idle polling & discovery
 * 8 = diagnostics, statistics, cold background telemetry
 */
export type SchedulerPriority = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type TransportLane =
  'lan' | 'cloud' | 'matter' | 'hap' | 'mqtt' | 'ble_hosted' | 'discovery';

export type TaskKind =
  | 'command'
  | 'poll'
  | 'reconcile'
  | 'subscribe'
  | 'keepalive'
  | 'auth_refresh'
  | 'discovery'
  | 'cloud_sync'
  | 'telemetry';

export type PollingTier =
  | 'post_command'
  | 'active_ui'
  | 'active_device'
  | 'idle_stable'
  | 'unavailable_backoff'
  | 'push_reconcile'
  | 'critical_safety';

export type DeviceAvailability = 'online' | 'offline' | 'unknown' | 'unavailable';

export const SAFETY_CAPABILITIES: ReadonlySet<string> = new Set([
  'leak',
  'water_leak',
  'smoke',
  'co',
  'gas',
  'motion',
  'occupancy',
  'door',
  'window',
  'contact',
  'tamper',
  'lock',
  'security',
  'alarm',
  'siren',
]);

export const EDGE_EVENT_CAPABILITIES: ReadonlySet<string> = new Set([
  'button',
  'press',
  'action',
  'doorbell',
  'motion_event',
  'trigger',
]);

/** Capabilities where multiple commands represent stateful transitions rather than idempotent overwrites. */
export const NON_COALESCIBLE_ACTIONS: ReadonlySet<string> = new Set([
  'toggle',
  'step',
  'lock',
  'unlock',
  'arm',
  'disarm',
  'trigger_siren',
  'stop_siren',
]);

export interface SchedulerTask {
  readonly id: string;
  readonly kind: TaskKind;
  readonly lane: TransportLane;
  readonly priority: SchedulerPriority;
  readonly integrationId: string;
  readonly endpointId?: string;
  readonly coalesceKey?: string;
  readonly deadlineMs?: number;
  readonly ttlMs?: number;
  readonly createdAtMs: number;
  readonly timeoutMs?: number;
  readonly criticalSafety?: boolean;
  readonly run: (signal: AbortSignal) => Promise<unknown>;
}

export interface LaneBudgetConfig {
  readonly maxConcurrency: number;
  readonly maxQueueDepth: number;
  readonly minSpacingMs?: number;
}

export interface SchedulerStats {
  readonly enqueued: number;
  readonly executed: number;
  readonly coalescedInFlight: number;
  readonly rejectedQuota: number;
  readonly shedBackpressure: number;
  readonly expiredTtl: number;
  readonly timeouts: number;
  readonly retriesScheduled: number;
  readonly perLaneExecuted: Readonly<Record<TransportLane, number>>;
  readonly perLaneQueueDepth: Readonly<Record<TransportLane, number>>;
  readonly perLaneActive: Readonly<Record<TransportLane, number>>;
}

export interface DemandLease {
  readonly consumerId: string;
  readonly consumerKind:
    'desktop' | 'mobile' | 'automation' | 'dashboard' | 'cloud' | 'cluster' | 'background';
  readonly endpointId: string;
  readonly maxStalenessMs: number;
  readonly safetyCritical?: boolean;
  readonly registeredAtMs: number;
}

export type SubscriptionStatus =
  'active' | 'expiring' | 'reconnecting' | 'fallback_polling' | 'stopped';

export interface SubscriptionRecord {
  readonly subscriptionId: string;
  readonly integrationId: string;
  readonly endpointId: string;
  readonly lane: TransportLane;
  readonly mechanism: string;
  readonly ttlMs: number;
  readonly renewBeforeMs: number;
  readonly status: SubscriptionStatus;
  readonly lastEventAtMs: number;
  readonly lastRenewedAtMs: number;
  readonly lastSequence?: number;
  readonly consecutiveMisses: number;
}

export interface PollingTargetConfig {
  readonly targetId: string;
  readonly endpointId: string;
  readonly integrationId: string;
  readonly lane: TransportLane;
  readonly capabilityHint?: string;
  readonly safetyCritical?: boolean;
  readonly pushCapable?: boolean;
  readonly batteryPowered?: boolean;
  readonly postCommandMs?: number;
  readonly activeUiMs?: number;
  readonly activeDeviceMs?: number;
  readonly idleStableMs?: number;
  readonly pushReconcileMs?: number;
  readonly maxBackoffMs?: number;
}

export interface QueuedCommandSpec {
  readonly id: string;
  readonly endpointId: string;
  readonly capability: string;
  readonly value: unknown;
  readonly lane: TransportLane;
  readonly priority: SchedulerPriority;
  readonly enqueuedAtMs: number;
  readonly ttlMs?: number;
  readonly source: 'user' | 'automation' | 'recovery' | 'scene';
  readonly actionType?: string;
}
