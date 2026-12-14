/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  AutonomousNetworkRecoveryManager,
  HausNetworkScheduler,
  LocalAutomationEngine,
  UnifiedDeviceStateCache,
} from '../../src/index.js';
import type { AutomationExecutorEnvironment } from '../../src/automation/executor.js';

interface BenchmarkRow {
  readonly devices: number;
  readonly naiveJsonBytesPerTick: number;
  readonly optimizedDeltaBytesPerTick: number;
  readonly naivePollsPerHour: number;
  readonly optimizedRequestsPerHour: number;
  readonly p99DispatchMs: number;
}

describe('Phase 77 Autonomous Network Recovery Torture (10,000 Reconnects / 168h Outage) & Multi-Scale Benchmarks', () => {
  it('never gives up across 10,000 reconnect failures and 168h virtual outage, preserving creds & isolating WAN', async () => {
    let nowMs = 1_000_000;
    const rec = new AutonomousNetworkRecoveryManager({
      now: () => nowMs,
      seed: 1337,
      l2ThresholdAttempts: 6,
      l3ThresholdAttempts: 12,
      l4ThresholdAttempts: 36,
      minUptimeBeforeRebootMs: 300_000,
      maxRebootsPerWindow: 2,
      rebootWindowMs: 3_600_000,
    });

    // Wrong password reaches AUTHENTICATION_REQUIRED without wiping stored credentials.
    rec.beginConnect();
    for (let i = 0; i < 6; i++) {
      nowMs += 1_000;
      rec.onDisconnectOrFailure('wrong_password');
    }
    expect(rec.getTelemetry().state).toBe('AUTHENTICATION_REQUIRED');
    expect(rec.getTelemetry().credentialsPreserved).toBe(true);

    // Recovered association -> 1,000 sequential disconnect/reconnect recovery cycles!
    rec.onWifiAssociated();
    rec.onIpAcquired(true);
    for (let cycle = 0; cycle < 1_000; cycle++) {
      nowMs += 5_000;
      const d = rec.onDisconnectOrFailure(cycle % 2 === 0 ? 'beacon_timeout' : 'roaming_ap_switch');
      expect(d.nextRetryDelayMs).toBeGreaterThanOrEqual(250);
      expect(d.nextRetryDelayMs).toBeLessThanOrEqual(60_000);
      nowMs += d.nextRetryDelayMs;
      rec.onWifiAssociated();
      rec.onIpAcquired(true);
    }
    expect(rec.getTelemetry().successfulReconnects).toBeGreaterThanOrEqual(1_000);

    // 168-hour continuous virtual AP outage (10,080 steps of 60s = 7 days): never halts, rate-limits reboots cleanly.
    for (let step = 0; step < 10_080; step++) {
      const d = rec.onDisconnectOrFailure('ap_gone');
      expect(d.nextRetryDelayMs).toBeLessThanOrEqual(60_000);
      nowMs += 60_000;
    }
    const tel = rec.getTelemetry();
    expect(tel.state).toBe('NETWORK_RECOVERY');
    expect(tel.totalAttempts).toBe(4 + 1_000 + 10_080);
    // Max 2 reboots per hour * 168h => strictly rate-limited, never boot-looping!
    expect(tel.rebootsTriggered).toBeLessThanOrEqual(336);
    expect(tel.escalationCounts.L2_NETIF_DHCP_DNS_RESET).toBeGreaterThan(0);

    // AP returns with WAN still down -> LAN_READY / INTERNET_UNAVAILABLE immediately operational,
    // Cloud stays queued while LAN recovery stages execute cleanly!
    rec.onWifiAssociated();
    expect(rec.onIpAcquired(false)).toBe('INTERNET_UNAVAILABLE');
    expect(rec.isLanReady()).toBe(true);

    const drainedOrder: string[] = [];
    rec.enqueuePostReconnectAction({
      id: 'bg-diag',
      stage: 'background_telemetry',
      lane: 'lan',
      priority: 8,
      isStateSync: true,
      enqueuedAtMs: nowMs,
      run: () => {
        drainedOrder.push('bg-diag');
      },
    });
    rec.enqueuePostReconnectAction({
      id: 'cloud-push',
      stage: 'cloud_sync',
      lane: 'cloud',
      priority: 6,
      isStateSync: true,
      enqueuedAtMs: nowMs,
      run: () => {
        drainedOrder.push('cloud-push');
      },
    });
    rec.enqueuePostReconnectAction({
      id: 'safety-reconcile',
      stage: 'critical_safety',
      lane: 'lan',
      priority: 1,
      isStateSync: true,
      enqueuedAtMs: nowMs,
      run: () => {
        drainedOrder.push('safety-reconcile');
      },
    });
    rec.enqueuePostReconnectAction({
      id: 'mdns-rejoin',
      stage: 'netif_mdns',
      lane: 'discovery',
      priority: 5,
      isStateSync: true,
      enqueuedAtMs: nowMs,
      run: () => {
        drainedOrder.push('mdns-rejoin');
      },
    });

    const b1 = await rec.drainPostReconnectBatch(10);
    expect(b1.executedIds).toEqual(['mdns-rejoin', 'safety-reconcile', 'bg-diag']);
    expect(b1.remaining).toBe(1);

    rec.onWanProbeResult(true);
    const b2 = await rec.drainPostReconnectBatch(10);
    expect(b2.executedIds).toEqual(['cloud-push']);
    expect(drainedOrder).toEqual(['mdns-rejoin', 'safety-reconcile', 'bg-diag', 'cloud-push']);
  });

  it('benchmarks BEFORE vs AFTER across 10..5,000 devices with real measurable delta & poll reduction', async () => {
    const scales = [10, 25, 50, 100, 200, 500, 1000, 2000, 5000] as const;
    const rows: BenchmarkRow[] = [];

    for (const count of scales) {
      let nowMs = 1_000;
      const cache = new UnifiedDeviceStateCache({ now: () => nowMs });
      const sched = new HausNetworkScheduler({ now: () => nowMs, stateCache: cache });

      const env: AutomationExecutorEnvironment = {
        getEndpointState: (ep, prop) => cache.getEffectiveState(ep)[prop],
        now: () => new Date(nowMs),
        executeDeviceCommand: async () => undefined,
        activateScene: async () => undefined,
        callScript: async () => undefined,
        sendNotification: async () => undefined,
      };
      const engine = new LocalAutomationEngine(env);

      // Register initial full snapshots (8 attributes per endpoint)
      for (let i = 0; i < count; i++) {
        const ep = `ep_${i}`;
        cache.applyReported(ep, {
          state: 'on',
          on_off: true,
          brightness: 200,
          color_temp_kelvin: 3000,
          power_w: 9.4,
          voltage: 230,
          firmware: '1.2.3',
          linkquality: 94,
        });
        // 80% push-enabled with healthy subscriptions (Matter/HAP/MQTT/Shelly WS/WLED WS/Xiaomi/Tuya)
        const push = i % 5 !== 0;
        sched.registerPollingTarget({
          targetId: `poll_${i}`,
          endpointId: ep,
          integrationId: push ? 'shelly' : 'tplink',
          lane: 'lan',
          pushCapable: push,
        });
        if (push) {
          sched.registerSubscription({
            subscriptionId: `sub_${i}`,
            integrationId: 'shelly',
            endpointId: ep,
            lane: 'lan',
            mechanism: 'rpc_ws_notify',
            ttlMs: 300_000,
            renewBeforeMs: 30_000,
          });
        }
        if (i < Math.min(200, count)) {
          engine.registerRule({
            schemaVersion: 1,
            id: `r_${i}`,
            name: `Rule ${i}`,
            enabled: true,
            mode: 'parallel',
            triggers: [{ type: 'state', endpointId: ep, property: 'power', to: 'off' }],
            actions: [],
          });
        }
      }

      // Advance past active window (300s) to measure true steady idle polling vs naive 15s fixed polling.
      nowMs += 300_000;
      const beforeDeltaBytes = cache.getMetrics().deltaBytesEmitted;
      const beforeFullBytes = cache.getMetrics().equivalentFullStateBytes;
      const latenciesMs: number[] = [];

      const sampleOps = Math.min(count, 200);
      for (let i = 0; i < sampleOps; i++) {
        const t0 = performance.now();
        cache.applyReported(`ep_${i}`, { brightness: 180 });
        await engine.dispatch({
          type: 'state',
          endpointId: `ep_${i}`,
          property: 'voltage',
          to: 231,
        });
        latenciesMs.push(performance.now() - t0);
      }

      const deltaBytes = cache.getMetrics().deltaBytesEmitted - beforeDeltaBytes;
      const fullBytes = cache.getMetrics().equivalentFullStateBytes - beforeFullBytes;

      // Idle 1-hour request calculation:
      // BEFORE: every device polled every 15s (HaIntegrationEntities/Tuya/Hub baseline) = 240 req/h/dev
      // AFTER: push devices reconcile every 90s (40/h), non-push idle stable every 45s (80/h) -> weighted mean!
      let optReqsPerHour = 0;
      for (let i = 0; i < count; i++) {
        const intervalMs = sched.computeNextPollIntervalMs(`poll_${i}`);
        optReqsPerHour += Math.round(3_600_000 / intervalMs);
      }

      latenciesMs.sort((a, b) => a - b);
      const p99 =
        latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.99))] ?? 0;

      rows.push({
        devices: count,
        naiveJsonBytesPerTick: fullBytes,
        optimizedDeltaBytesPerTick: deltaBytes,
        naivePollsPerHour: count * 240,
        optimizedRequestsPerHour: optReqsPerHour,
        p99DispatchMs: Math.round(p99 * 1000) / 1000,
      });

      expect(deltaBytes).toBeLessThan(fullBytes);
      expect(optReqsPerHour).toBeLessThan(count * 100);
      expect(p99).toBeLessThan(20);
    }

    console.log('PHASE77_BENCHMARK_TABLE=' + JSON.stringify(rows));
    expect(rows).toHaveLength(9);
  });
});
