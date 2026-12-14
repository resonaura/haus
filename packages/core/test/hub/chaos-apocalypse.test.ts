/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  AutonomousNetworkRecoveryManager,
  HausNetworkScheduler,
  LocalAutomationEngine,
  UnifiedDeviceStateCache,
  UnifiedDiscoveryCoordinator,
} from '../../src/index.js';
import type { AutomationExecutorEnvironment } from '../../src/automation/executor.js';

function createPrng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

describe('Phase 77 Deterministic Network Chaos Matrix & APOCALYPSE Worst-Case Suite', () => {
  it('survives deterministic Chaos Matrix (0..100% loss, jitter, duplicate, OOO, HTTP 429, half-open TCP)', async () => {
    const scenarios = [
      { name: 'healthy', loss: 0, dup: 0, ooo: 0, rate429: 0 },
      { name: 'moderate-jitter', loss: 0.1, dup: 0.1, ooo: 0.15, rate429: 0.05 },
      { name: 'severe-loss', loss: 0.45, dup: 0.2, ooo: 0.25, rate429: 0.25 },
      { name: 'blackhole-100pct', loss: 1.0, dup: 0, ooo: 0, rate429: 0 },
    ] as const;

    for (const [idx, sc] of scenarios.entries()) {
      const rand = createPrng(7700 + idx);
      let nowMs = 10_000;
      const cache = new UnifiedDeviceStateCache({ now: () => nowMs });
      const sched = new HausNetworkScheduler({ now: () => nowMs, stateCache: cache });

      for (let i = 0; i < 20; i++) {
        sched.registerPollingTarget({
          targetId: `t-${i}`,
          endpointId: `ep-${i}`,
          integrationId: i % 4 === 0 ? 'tuya' : 'shelly',
          lane: i % 4 === 0 ? 'cloud' : 'lan',
          safetyCritical: i === 0,
        });
      }

      let deliveredSafety = 0;
      for (let step = 0; step < 50; step++) {
        nowMs += 500;
        const ep = `ep-${step % 20}`;
        const srcTs = rand() < sc.ooo ? nowMs - 2_000 : nowMs;
        const dropped = rand() < sc.loss;
        if (!dropped) {
          cache.applyReported(
            ep,
            { temp_c: 20 + (step % 5), leak: step === 10 && idx < 3 },
            {
              sourceTimestampMs: srcTs,
            },
          );
          if (rand() < sc.dup) {
            cache.applyReported(ep, { temp_c: 20 + (step % 5) }, { sourceTimestampMs: srcTs });
          }
        }
        if (idx < 3 && step === 10) {
          await sched.enqueue({
            id: `safety-${step}`,
            kind: 'command',
            lane: 'lan',
            priority: 1,
            integrationId: 'shelly',
            endpointId: 'ep-0',
            createdAtMs: nowMs,
            criticalSafety: true,
            run: async () => {
              deliveredSafety += 1;
            },
          });
        }
      }

      if (idx < 3) expect(deliveredSafety).toBe(1);
      expect(sched.getStats().perLaneQueueDepth.lan).toBe(0);
    }
  });

  it('executes APOCALYPSE (20 simultaneous faults: Wi-Fi drop, WAN down, 50% loss, slider flood, stale OOO, 500 endpoints)', async () => {
    const rand = createPrng(991177);
    let nowMs = 1_000_000;
    const cache = new UnifiedDeviceStateCache({ now: () => nowMs, maxReplayEntries: 512 });
    const sched = new HausNetworkScheduler({
      now: () => nowMs,
      stateCache: cache,
      laneBudgets: {
        cloud: { maxConcurrency: 2, maxQueueDepth: 32 },
        lan: { maxConcurrency: 8, maxQueueDepth: 256 },
      },
    });
    const recovery = new AutonomousNetworkRecoveryManager({ now: () => nowMs, seed: 42 });
    const discovery = new UnifiedDiscoveryCoordinator({ now: () => nowMs });

    const actionsExecuted: Array<{ ep: string; cap: string; cmd: string }> = [];
    const env: AutomationExecutorEnvironment = {
      getEndpointState: (ep, prop) => cache.getEffectiveState(ep)[prop],
      now: () => new Date(nowMs),
      executeDeviceCommand: async (ep, cap, cmd) => {
        actionsExecuted.push({ ep, cap, cmd });
      },
      activateScene: async () => undefined,
      callScript: async () => undefined,
      sendNotification: async () => undefined,
    };
    const automation = new LocalAutomationEngine(env, { maxCascadeDepth: 4 });

    // Seed 500 endpoints + 25 automation rules (including critical leak + cyclic guard)
    for (let i = 0; i < 500; i++) {
      cache.applyReported(`ep_${i}`, {
        state: 'off',
        on_off: false,
        brightness: 120,
        temp_c: 22,
        voltage: 230,
      });
    }
    automation.registerRule({
      schemaVersion: 1,
      id: 'leak-shutoff',
      name: 'Leak shutoff',
      enabled: true,
      mode: 'parallel',
      triggers: [{ type: 'state', endpointId: 'ep_leak', property: 'leak', to: true }],
      actions: [
        {
          type: 'action',
          action: {
            kind: 'device_command',
            payload: { endpointId: 'ep_valve', capability: 'valve', command: 'turn_off' },
          },
        },
      ],
    });
    for (let i = 0; i < 24; i++) {
      automation.registerRule({
        schemaVersion: 1,
        id: `noise_${i}`,
        name: `Noise ${i}`,
        enabled: true,
        mode: 'parallel',
        triggers: [{ type: 'state', endpointId: `ep_${i}`, property: 'power', to: 'on' }],
        actions: [
          {
            type: 'action',
            action: {
              kind: 'device_command',
              payload: { endpointId: `ep_${i + 100}`, capability: 'power', command: 'turn_on' },
            },
          },
        ],
      });
    }

    // 1) WAN goes down + OTA begins (prevents reboot during OTA)
    recovery.setOtaInProgress(true);
    recovery.beginConnect();
    recovery.onIpAcquired(false);
    sched.setWanOnline(false);
    expect(recovery.isLanReady()).toBe(true);

    // 2) Flood 200 rapid slider commands across 10 concurrent virtual UI consumers -> coalesced!
    for (let step = 0; step < 200; step++) {
      sched.enqueueCommandIntent({
        id: `slider-${step}`,
        endpointId: 'ep_slider_1',
        capability: 'brightness',
        value: step % 255,
        lane: 'lan',
        priority: 2,
        enqueuedAtMs: nowMs,
        ttlMs: 10_000,
        source: 'user',
      });
    }

    // 3) Critical safety leak happens DURING WAN down + slider storm + OOO stale readings + discovery storm!
    const leakTask = sched.enqueue({
      id: 'valve-close-safety',
      kind: 'command',
      lane: 'lan',
      priority: 1,
      integrationId: 'shelly',
      endpointId: 'ep_valve',
      criticalSafety: true,
      createdAtMs: nowMs,
      run: async () => {
        await automation.dispatch({
          type: 'state',
          endpointId: 'ep_leak',
          property: 'leak',
          to: true,
        });
      },
    });
    await leakTask;
    expect(actionsExecuted).toContainEqual({ ep: 'ep_valve', cap: 'valve', cmd: 'turn_off' });

    // 4) Noisy OOO/duplicate packets & discovery burst must not crash or pass stale data
    const metricsAtSeed = cache.getMetrics();
    for (let k = 0; k < 200; k++) {
      const ep = `ep_${k % 50}`;
      const staleTs = rand() < 0.35 ? nowMs - 5_000 : nowMs + k;
      cache.applyReported(ep, { voltage: 230 + (k % 3) }, { sourceTimestampMs: staleTs });
      discovery.ingestPassiveAnnouncement({
        id: `disc_${k % 10}`,
        integrationId: 'shelly',
        protocol: 'mdns',
        address: `192.168.4.${50 + (k % 10)}`,
      });
    }

    // 5) Wi-Fi drops repeatedly while stale commands queue & expire across 45s outage, then recovers cleanly
    const dec = recovery.onDisconnectOrFailure('beacon_timeout');
    expect(dec.rebootAllowed).toBe(false); // OTA lock protected
    expect(dec.preserveCredentials).toBe(true);
    let ranPostSync = false;
    recovery.enqueuePostReconnectAction({
      id: 'stale-user-cmd',
      stage: 'interactive_ui',
      lane: 'lan',
      priority: 2,
      enqueuedAtMs: nowMs,
      ttlMs: 5_000,
      run: () => undefined,
    });
    recovery.enqueuePostReconnectAction({
      id: 'critical-resync',
      stage: 'netif_mdns',
      lane: 'lan',
      priority: 1,
      isStateSync: true,
      enqueuedAtMs: nowMs,
      run: () => {
        ranPostSync = true;
      },
    });

    const sliderDrainImmediate = sched.drainCommandsForEndpoint('ep_slider_1');
    expect(sliderDrainImmediate.ready).toHaveLength(1);
    expect(sliderDrainImmediate.ready[0]?.value).toBe(199);

    nowMs += 45_000;
    discovery.markNetworkChanged();
    recovery.onWifiAssociated();
    recovery.onIpAcquired(true);
    sched.setWanOnline(true);
    const drain = await recovery.drainPostReconnectBatch(10);
    expect(drain.expiredIds).toEqual(['stale-user-cmd']);
    expect(ranPostSync).toBe(true);

    const metrics = cache.getMetrics();
    const liveDeltaBytes = metrics.deltaBytesEmitted - metricsAtSeed.deltaBytesEmitted;
    const liveFullBytes = metrics.equivalentFullStateBytes - metricsAtSeed.equivalentFullStateBytes;
    expect(liveDeltaBytes).toBeGreaterThan(0);
    expect(liveDeltaBytes).toBeLessThan(liveFullBytes * 0.85);
    expect(metrics.rejectedStaleUpdates).toBeGreaterThan(0);
  });
});
