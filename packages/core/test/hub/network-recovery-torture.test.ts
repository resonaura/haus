/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  AutonomousNetworkRecoveryManager,
  HausNetworkScheduler,
  UnifiedDeviceStateCache,
} from '../../src/index.js';

describe('Phase 77 Autonomous Network Recovery Torture (10,000 Reconnects / 168h Outage)', () => {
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

  it('asks devices that push less often than those that do not, and sends changes instead of whole states', () => {
    let nowMs = 1_000;
    const cache = new UnifiedDeviceStateCache({ now: () => nowMs });
    const sched = new HausNetworkScheduler({ now: () => nowMs, stateCache: cache });
    const count = 25;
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
    }

    // Past the active window (300s), so that this is the steady idle rate.
    nowMs += 300_000;
    const before = cache.getMetrics();
    const deltaBefore = before.deltaBytesEmitted;
    const fullBefore = before.equivalentFullStateBytes;
    for (let i = 0; i < count; i++) cache.applyReported(`ep_${i}`, { brightness: 180 });
    const after = cache.getMetrics();
    expect(after.deltaBytesEmitted - deltaBefore).toBeLessThan(
      after.equivalentFullStateBytes - fullBefore,
    );

    // A fixed 15s poll would be 240 requests an hour for each device.
    let requestsPerHour = 0;
    for (let i = 0; i < count; i++)
      requestsPerHour += Math.round(3_600_000 / sched.computeNextPollIntervalMs(`poll_${i}`));
    expect(requestsPerHour).toBeLessThan(count * 100);
    expect(sched.computeNextPollIntervalMs('poll_1')).toBeGreaterThan(
      sched.computeNextPollIntervalMs('poll_0'),
    );
  });
});
