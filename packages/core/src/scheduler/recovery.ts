/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { SchedulerPriority, TransportLane } from './types.js';

export type NetworkRecoveryState =
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'ASSOCIATED'
  | 'WAITING_FOR_IP'
  | 'LAN_READY'
  | 'INTERNET_UNAVAILABLE'
  | 'ONLINE'
  | 'RECONNECT_BACKOFF'
  | 'NETWORK_RECOVERY'
  | 'AUTHENTICATION_REQUIRED'
  | 'PROVISIONING_REQUIRED';

export type RecoveryReason =
  | 'beacon_timeout'
  | 'ap_gone'
  | 'auth_fail'
  | 'wrong_password'
  | 'handshake_timeout'
  | 'dhcp_timeout'
  | 'ip_lost'
  | 'roaming_ap_switch'
  | 'driver_stall'
  | 'dns_fail'
  | 'wan_down'
  | 'manual_reconnect'
  | 'unknown';

export type EscalationLevel =
  'L1_RETRY' | 'L2_NETIF_DHCP_DNS_RESET' | 'L3_CONTROLLED_WIFI_REINIT' | 'L4_CONTROLLED_REBOOT';

export type PostReconnectStage =
  | 'netif_mdns'
  | 'critical_safety'
  | 'interactive_ui'
  | 'matter_hap_mqtt'
  | 'lan_devices'
  | 'cloud_sync'
  | 'background_telemetry';

export const RECOVERY_STAGE_ORDER: readonly PostReconnectStage[] = [
  'netif_mdns',
  'critical_safety',
  'interactive_ui',
  'matter_hap_mqtt',
  'lan_devices',
  'cloud_sync',
  'background_telemetry',
];

const BACKOFF_LADDER_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 60_000] as const;

export interface RecoveryQueuedAction {
  readonly id: string;
  readonly stage: PostReconnectStage;
  readonly lane: TransportLane;
  readonly priority: SchedulerPriority;
  readonly endpointId?: string;
  readonly enqueuedAtMs: number;
  readonly ttlMs?: number;
  readonly isStateSync?: boolean;
  readonly run: () => Promise<void> | void;
}

export interface RecoveryStepDecision {
  readonly state: NetworkRecoveryState;
  readonly escalation: EscalationLevel;
  readonly nextRetryDelayMs: number;
  readonly totalAttempts: number;
  readonly rebootAllowed: boolean;
  readonly preserveCredentials: true;
  readonly lanOperational: boolean;
  readonly cloudOperational: boolean;
}

export interface RecoveryTelemetrySnapshot {
  readonly state: NetworkRecoveryState;
  readonly escalation: EscalationLevel;
  readonly totalAttempts: number;
  readonly successfulReconnects: number;
  readonly lastReason: RecoveryReason;
  readonly currentBackoffMs: number;
  readonly wanReachable: boolean;
  readonly lanOperational: boolean;
  readonly credentialsPreserved: true;
  readonly expiredQueuedCommands: number;
  readonly rebootsTriggered: number;
  readonly escalationCounts: Readonly<Record<EscalationLevel, number>>;
}

export class AutonomousNetworkRecoveryManager {
  private readonly now: () => number;
  private readonly l2ThresholdAttempts: number;
  private readonly l3ThresholdAttempts: number;
  private readonly l4ThresholdAttempts: number;
  private readonly minUptimeBeforeRebootMs: number;
  private readonly maxRebootsPerWindow: number;
  private readonly rebootWindowMs: number;

  private prngState = 0x9e3779b9;
  private state: NetworkRecoveryState = 'DISCONNECTED';
  private escalation: EscalationLevel = 'L1_RETRY';
  private totalAttempts = 0;
  private consecutiveFailures = 0;
  private successfulReconnects = 0;
  private lastReason: RecoveryReason = 'unknown';
  private currentBackoffMs: number = BACKOFF_LADDER_MS[0];
  private startedAtMs: number;
  private lastConnectedAtMs = 0;
  private lastDisconnectedAtMs = 0;
  private otaInProgress = false;
  private provisioned = true;
  private authFailureCount = 0;
  private wanReachable = true;
  private rebootsTriggered = 0;
  private rebootTimestampsMs: number[] = [];
  private expiredQueuedCommands = 0;

  private readonly escalationCounts: Record<EscalationLevel, number> = {
    L1_RETRY: 0,
    L2_NETIF_DHCP_DNS_RESET: 0,
    L3_CONTROLLED_WIFI_REINIT: 0,
    L4_CONTROLLED_REBOOT: 0,
  };

  private readonly pendingRecoveryQueue: RecoveryQueuedAction[] = [];

  constructor(options?: {
    now?: () => number;
    seed?: number;
    l2ThresholdAttempts?: number;
    l3ThresholdAttempts?: number;
    l4ThresholdAttempts?: number;
    minUptimeBeforeRebootMs?: number;
    maxRebootsPerWindow?: number;
    rebootWindowMs?: number;
    provisioned?: boolean;
  }) {
    this.now = options?.now ?? (() => Date.now());
    if (options?.seed !== undefined) this.prngState = options.seed >>> 0 || 1;
    this.l2ThresholdAttempts = Math.max(3, options?.l2ThresholdAttempts ?? 6);
    this.l3ThresholdAttempts = Math.max(6, options?.l3ThresholdAttempts ?? 12);
    this.l4ThresholdAttempts = Math.max(18, options?.l4ThresholdAttempts ?? 36);
    this.minUptimeBeforeRebootMs = Math.max(30_000, options?.minUptimeBeforeRebootMs ?? 300_000);
    this.maxRebootsPerWindow = Math.max(1, options?.maxRebootsPerWindow ?? 2);
    this.rebootWindowMs = Math.max(60_000, options?.rebootWindowMs ?? 3_600_000);
    this.provisioned = options?.provisioned ?? true;
    this.startedAtMs = this.now();
    if (!this.provisioned) this.state = 'PROVISIONING_REQUIRED';
  }

  setOtaInProgress(inProgress: boolean): void {
    this.otaInProgress = inProgress;
  }

  setProvisioned(provisioned: boolean): void {
    this.provisioned = provisioned;
    if (!provisioned) this.state = 'PROVISIONING_REQUIRED';
    else if (this.state === 'PROVISIONING_REQUIRED') this.state = 'DISCONNECTED';
  }

  beginConnect(): NetworkRecoveryState {
    if (!this.provisioned) {
      this.state = 'PROVISIONING_REQUIRED';
      return this.state;
    }
    this.state = 'CONNECTING';
    return this.state;
  }

  onWifiAssociated(): NetworkRecoveryState {
    this.state = 'ASSOCIATED';
    return this.state;
  }

  onWaitingForIp(): NetworkRecoveryState {
    this.state = 'WAITING_FOR_IP';
    return this.state;
  }

  onIpAcquired(wanReachable: boolean): NetworkRecoveryState {
    const nowMs = this.now();
    this.consecutiveFailures = 0;
    this.authFailureCount = 0;
    this.escalation = 'L1_RETRY';
    this.currentBackoffMs = BACKOFF_LADDER_MS[0];
    this.lastConnectedAtMs = nowMs;
    this.wanReachable = wanReachable;
    if (this.lastDisconnectedAtMs > 0) this.successfulReconnects += 1;
    this.state = wanReachable ? 'ONLINE' : 'INTERNET_UNAVAILABLE';
    return this.state;
  }

  /**
   * WAN/Cloud outage updates domain state WITHOUT touching Wi-Fi association or LAN readiness.
   */
  onWanProbeResult(wanReachable: boolean): NetworkRecoveryState {
    this.wanReachable = wanReachable;
    if (this.isLanReady()) {
      this.state = wanReachable ? 'ONLINE' : 'INTERNET_UNAVAILABLE';
    }
    return this.state;
  }

  /**
   * Called on ANY recoverable Wi-Fi disconnect/failure.
   * Never gives up after N attempts: retries indefinitely with bounded jittered exponential backoff.
   */
  onDisconnectOrFailure(reason: RecoveryReason): RecoveryStepDecision {
    const nowMs = this.now();
    this.lastReason = reason;
    if (this.isLanReady()) this.lastDisconnectedAtMs = nowMs;

    if (!this.provisioned) {
      this.state = 'PROVISIONING_REQUIRED';
      return this.buildDecision(300_000, false);
    }

    if (reason === 'wrong_password' || reason === 'auth_fail') {
      this.authFailureCount += 1;
      if (this.authFailureCount >= 5) {
        this.state = 'AUTHENTICATION_REQUIRED';
        // Low-frequency passive recheck instead of hammering the AP, preserving stored credentials.
        return this.buildDecision(60_000, false);
      }
    } else {
      this.authFailureCount = 0;
    }

    this.totalAttempts += 1;
    this.consecutiveFailures += 1;

    const ladderIdx = Math.min(BACKOFF_LADDER_MS.length - 1, this.consecutiveFailures - 1);
    const baseMs = BACKOFF_LADDER_MS[ladderIdx] ?? 60_000;
    const jitteredMs = this.applyJitter(baseMs);
    this.currentBackoffMs = jitteredMs;

    let rebootAllowed = false;
    if (this.consecutiveFailures >= this.l4ThresholdAttempts) {
      this.escalation = 'L4_CONTROLLED_REBOOT';
      rebootAllowed = this.canPerformControlledReboot(nowMs);
      if (rebootAllowed) {
        this.rebootsTriggered += 1;
        this.rebootTimestampsMs.push(nowMs);
        this.escalationCounts.L4_CONTROLLED_REBOOT += 1;
      } else {
        this.escalation = 'L3_CONTROLLED_WIFI_REINIT';
        this.escalationCounts.L3_CONTROLLED_WIFI_REINIT += 1;
      }
      this.state = 'NETWORK_RECOVERY';
    } else if (this.consecutiveFailures >= this.l3ThresholdAttempts) {
      this.escalation = 'L3_CONTROLLED_WIFI_REINIT';
      this.escalationCounts.L3_CONTROLLED_WIFI_REINIT += 1;
      this.state = 'NETWORK_RECOVERY';
    } else if (this.consecutiveFailures >= this.l2ThresholdAttempts) {
      this.escalation = 'L2_NETIF_DHCP_DNS_RESET';
      this.escalationCounts.L2_NETIF_DHCP_DNS_RESET += 1;
      this.state = 'NETWORK_RECOVERY';
    } else {
      this.escalation = 'L1_RETRY';
      this.escalationCounts.L1_RETRY += 1;
      this.state = 'RECONNECT_BACKOFF';
    }

    return this.buildDecision(jitteredMs, rebootAllowed);
  }

  enqueuePostReconnectAction(action: RecoveryQueuedAction): void {
    this.pendingRecoveryQueue.push(action);
  }

  /**
   * Drains post-reconnect work strictly by recovery stage & priority, discarding expired stale commands
   * while keeping critical alerts and state resync actions intact.
   */
  async drainPostReconnectBatch(maxItems = 8): Promise<{
    readonly executedIds: readonly string[];
    readonly expiredIds: readonly string[];
    readonly remaining: number;
  }> {
    if (!this.isLanReady()) {
      return { executedIds: [], expiredIds: [], remaining: this.pendingRecoveryQueue.length };
    }

    const nowMs = this.now();
    this.pendingRecoveryQueue.sort((a, b) => {
      const stageDiff =
        RECOVERY_STAGE_ORDER.indexOf(a.stage) - RECOVERY_STAGE_ORDER.indexOf(b.stage);
      if (stageDiff !== 0) return stageDiff;
      return a.priority - b.priority;
    });

    const executedIds: string[] = [];
    const expiredIds: string[] = [];

    while (executedIds.length < maxItems && this.pendingRecoveryQueue.length > 0) {
      const next = this.pendingRecoveryQueue[0]!;
      if (next.stage === 'cloud_sync' && !this.wanReachable) {
        // Skip cloud sync while only LAN is ready; keep other queued LAN stages flowing.
        const lanIdx = this.pendingRecoveryQueue.findIndex((item) => item.stage !== 'cloud_sync');
        if (lanIdx < 0) break;
        const [lanItem] = this.pendingRecoveryQueue.splice(lanIdx, 1);
        if (!lanItem) break;
        await this.processAction(lanItem, nowMs, executedIds, expiredIds);
        continue;
      }

      this.pendingRecoveryQueue.shift();
      await this.processAction(next, nowMs, executedIds, expiredIds);
    }

    return {
      executedIds,
      expiredIds,
      remaining: this.pendingRecoveryQueue.length,
    };
  }

  private async processAction(
    action: RecoveryQueuedAction,
    nowMs: number,
    executedIds: string[],
    expiredIds: string[],
  ): Promise<void> {
    if (
      !action.isStateSync &&
      action.ttlMs !== undefined &&
      nowMs - action.enqueuedAtMs > action.ttlMs
    ) {
      this.expiredQueuedCommands += 1;
      expiredIds.push(action.id);
      return;
    }
    await action.run();
    executedIds.push(action.id);
  }

  isLanReady(): boolean {
    return (
      this.state === 'LAN_READY' || this.state === 'INTERNET_UNAVAILABLE' || this.state === 'ONLINE'
    );
  }

  getTelemetry(): RecoveryTelemetrySnapshot {
    return {
      state: this.state,
      escalation: this.escalation,
      totalAttempts: this.totalAttempts,
      successfulReconnects: this.successfulReconnects,
      lastReason: this.lastReason,
      currentBackoffMs: this.currentBackoffMs,
      wanReachable: this.wanReachable,
      lanOperational: this.isLanReady(),
      credentialsPreserved: true,
      expiredQueuedCommands: this.expiredQueuedCommands,
      rebootsTriggered: this.rebootsTriggered,
      escalationCounts: { ...this.escalationCounts },
    };
  }

  private canPerformControlledReboot(nowMs: number): boolean {
    if (this.otaInProgress) return false;
    if (nowMs - this.startedAtMs < this.minUptimeBeforeRebootMs) return false;
    this.rebootTimestampsMs = this.rebootTimestampsMs.filter(
      (ts) => nowMs - ts <= this.rebootWindowMs,
    );
    return this.rebootTimestampsMs.length < this.maxRebootsPerWindow;
  }

  private applyJitter(baseMs: number): number {
    this.prngState = (this.prngState * 1664525 + 1013904223) >>> 0;
    const norm = (this.prngState & 0xffff) / 0xffff; // [0, 1]
    const factor = 0.85 + norm * 0.3; // ±15% jitter
    return Math.max(250, Math.min(60_000, Math.round(baseMs * factor)));
  }

  private buildDecision(nextRetryDelayMs: number, rebootAllowed: boolean): RecoveryStepDecision {
    return {
      state: this.state,
      escalation: this.escalation,
      nextRetryDelayMs,
      totalAttempts: this.totalAttempts,
      rebootAllowed,
      preserveCredentials: true,
      lanOperational: this.isLanReady(),
      cloudOperational: this.state === 'ONLINE',
    };
  }
}
