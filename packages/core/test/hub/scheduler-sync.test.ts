/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  applyDeltaEnvelopeToMap,
  getIntegrationSyncProfile,
  HausNetworkScheduler,
  INTEGRATION_SYNC_MATRIX,
  LocalAutomationEngine,
  UNIFIED_INTEGRATION_CATALOG,
  UnifiedDeviceStateCache,
  UnifiedDiscoveryCoordinator,
} from '../../src/index.js';
import type { AutomationExecutorEnvironment } from '../../src/automation/executor.js';

describe('HausNetworkScheduler, UnifiedDeviceStateCache & Fine-Grained Automation Index', () => {
  it('isolates slow/blocked cloud lane from fast LAN/safety lane and prevents starvation', async () => {
    let nowMs = 1_000;
    const scheduler = new HausNetworkScheduler({
      now: () => nowMs,
      laneBudgets: {
        cloud: { maxConcurrency: 1, maxQueueDepth: 8 },
        lan: { maxConcurrency: 4, maxQueueDepth: 16 },
      },
    });

    let releaseCloud!: () => void;
    const cloudGate = new Promise<void>((res) => {
      releaseCloud = res;
    });
    const order: string[] = [];

    const pCloud = scheduler.enqueue({
      id: 'cloud-slow',
      kind: 'cloud_sync',
      lane: 'cloud',
      priority: 6,
      integrationId: 'tuya',
      createdAtMs: nowMs,
      timeoutMs: 0,
      run: async () => {
        await cloudGate;
        order.push('cloud-slow');
      },
    });

    const pLan = scheduler.enqueue({
      id: 'lan-safety',
      kind: 'command',
      lane: 'lan',
      priority: 1,
      integrationId: 'shelly',
      endpointId: 'ep_leak_1',
      createdAtMs: nowMs,
      criticalSafety: true,
      run: async () => {
        order.push('lan-safety');
      },
    });

    await pLan;
    expect(order).toEqual(['lan-safety']);

    releaseCloud();
    await pCloud;
    expect(order).toEqual(['lan-safety', 'cloud-slow']);

    // Verify anti-starvation ageing promotes an old priority-8 background task when waiting >=6s.
    nowMs = 10_000;
    const picked: string[] = [];
    scheduler.setWanOnline(false);
    await expect(
      scheduler.enqueue({
        id: 'cloud-poll-wan-down',
        kind: 'poll',
        lane: 'cloud',
        priority: 6,
        integrationId: 'tuya',
        createdAtMs: nowMs,
        run: async () => undefined,
      }),
    ).rejects.toThrow('cloud_suspended_wan_offline');

    const pLow = scheduler.enqueue({
      id: 'low-aged',
      kind: 'reconcile',
      lane: 'lan',
      priority: 8,
      integrationId: 'wled',
      createdAtMs: nowMs - 8_000,
      run: async () => {
        picked.push('low-aged');
      },
    });
    await pLow;
    expect(picked).toEqual(['low-aged']);
  });

  it('coalesces concurrent consumer refreshes into single-flight + serves fresh cache', async () => {
    let nowMs = 10_000;
    const cache = new UnifiedDeviceStateCache({ now: () => nowMs });
    const scheduler = new HausNetworkScheduler({ now: () => nowMs, stateCache: cache });

    let networkCalls = 0;
    let releaseFetch!: () => void;
    const gate = new Promise<void>((res) => {
      releaseFetch = res;
    });

    const pDesktop = scheduler.requestStateRefresh({
      endpointId: 'ep_living_lamp',
      integrationId: 'govee',
      lane: 'lan',
      consumerId: 'desktop-1',
      fetcher: async () => {
        networkCalls += 1;
        await gate;
        return { state: 'on', brightness: 180 };
      },
    });
    const pMobile = scheduler.requestStateRefresh({
      endpointId: 'ep_living_lamp',
      integrationId: 'govee',
      lane: 'lan',
      consumerId: 'mobile-1',
      fetcher: async () => {
        networkCalls += 1;
        return { state: 'on', brightness: 180 };
      },
    });
    const pAuto = scheduler.requestStateRefresh({
      endpointId: 'ep_living_lamp',
      integrationId: 'govee',
      lane: 'lan',
      consumerId: 'automation',
      fetcher: async () => {
        networkCalls += 1;
        return { state: 'on', brightness: 180 };
      },
    });

    releaseFetch();
    const [r1, r2, r3] = await Promise.all([pDesktop, pMobile, pAuto]);
    expect(networkCalls).toBe(1);
    expect(r1.state).toEqual({ state: 'on', brightness: 180 });
    expect(r2.state).toEqual({ state: 'on', brightness: 180 });
    expect(r3.state).toEqual({ state: 'on', brightness: 180 });

    // Within maxStalenessMs, additional consumer reads hit authoritative cache (0 packets).
    nowMs += 500;
    const rCached = await scheduler.requestStateRefresh({
      endpointId: 'ep_living_lamp',
      integrationId: 'govee',
      lane: 'lan',
      consumerId: 'dashboard-2',
      maxStalenessMs: 5_000,
      fetcher: async () => {
        networkCalls += 1;
        return { state: 'off' };
      },
    });
    expect(rCached.source).toBe('cache');
    expect(networkCalls).toBe(1);
    expect(scheduler.getStats().coalescedInFlight).toBe(2);
  });

  it('tracks field-level deltas, replay gap recovery, out-of-order rejection, and edge events', () => {
    let nowMs = 5_000;
    const cache = new UnifiedDeviceStateCache({ now: () => nowMs, maxReplayEntries: 4 });

    const d1 = cache.applyReported('ep_rgb_strip', {
      state: 'on',
      brightness: 100,
      color_temp_kelvin: 3200,
      power_w: 14.2,
      firmware: '2.4.1',
    });
    expect(d1?.rev).toBe(1);

    // Identical re-poll produces ZERO delta packets.
    nowMs += 1_000;
    const dDup = cache.applyReported('ep_rgb_strip', {
      state: 'on',
      brightness: 100,
      color_temp_kelvin: 3200,
    });
    expect(dDup).toBeUndefined();

    // Out-of-order older packet is rejected.
    const dStale = cache.applyReported(
      'ep_rgb_strip',
      { brightness: 10 },
      { sourceTimestampMs: 4_500 },
    );
    expect(dStale).toBeUndefined();

    // Partial brightness update emits only `brightness`.
    nowMs += 500;
    const d2 = cache.applyReported('ep_rgb_strip', { brightness: 140 });
    expect(d2?.changed).toEqual({ brightness: 140 });

    // Edge-triggered button press repeated twice emits two distinct deltas.
    nowMs += 200;
    const dBtn1 = cache.applyReported('ep_button_1', { press: 'single' });
    nowMs += 200;
    const dBtn2 = cache.applyReported('ep_button_1', { press: 'single' });
    expect(dBtn1?.edgeEvents?.[0]?.seq).toBe(1);
    expect(dBtn2?.edgeEvents?.[0]?.seq).toBe(2);

    // Client delta application + gap detection triggering snapshot fallback.
    const clientStates = new Map<string, Record<string, unknown>>();
    const clientRevs = new Map<string, number>();
    const snap = cache.buildSnapshot();
    const resSnap = applyDeltaEnvelopeToMap(clientStates, clientRevs, snap, 0);
    expect(resSnap.needsSnapshot).toBe(false);
    expect(clientStates.get('ep_rgb_strip')?.brightness).toBe(140);

    // Simulate client at rev=1 missing packets after replay buffer wraps (>4 events).
    for (let i = 0; i < 6; i++) {
      nowMs += 100;
      cache.applyReported('ep_rgb_strip', { brightness: 150 + i });
    }
    const replayMissed = cache.buildReplaySince(1);
    expect(replayMissed.mode).toBe('resync_required');
    expect(cache.getMetrics().byteSavingsRatio).toBeGreaterThan(0);
  });

  it('coalesces slider writes while enforcing toggle/lock barriers and TTL expiration', () => {
    let nowMs = 1_000;
    const scheduler = new HausNetworkScheduler({ now: () => nowMs });

    for (let v = 10; v <= 100; v += 10) {
      scheduler.enqueueCommandIntent({
        id: `cmd-${v}`,
        endpointId: 'ep_dimmer',
        capability: 'brightness',
        value: v,
        lane: 'lan',
        priority: 2,
        enqueuedAtMs: nowMs,
        source: 'user',
      });
    }
    // Barrier toggle stops later brightness update from swallowing pre-toggle brightness.
    scheduler.enqueueCommandIntent({
      id: 'cmd-toggle',
      endpointId: 'ep_dimmer',
      capability: 'on_off',
      actionType: 'toggle',
      value: null,
      lane: 'lan',
      priority: 2,
      enqueuedAtMs: nowMs,
      ttlMs: 5_000,
      source: 'user',
    });
    scheduler.enqueueCommandIntent({
      id: 'cmd-final-b',
      endpointId: 'ep_dimmer',
      capability: 'brightness',
      value: 55,
      lane: 'lan',
      priority: 2,
      enqueuedAtMs: nowMs,
      ttlMs: 5_000,
      source: 'user',
    });

    const drained = scheduler.drainCommandsForEndpoint('ep_dimmer');
    expect(drained.ready.map((c) => `${c.capability}:${c.actionType ?? c.value}`)).toEqual([
      'brightness:100',
      'on_off:toggle',
      'brightness:55',
    ]);

    // Stale command past TTL is discarded.
    scheduler.enqueueCommandIntent({
      id: 'stale-unlock',
      endpointId: 'ep_lock',
      capability: 'lock',
      actionType: 'unlock',
      value: false,
      lane: 'matter',
      priority: 1,
      enqueuedAtMs: nowMs,
      ttlMs: 2_000,
      source: 'automation',
    });
    nowMs += 10_000;
    const expired = scheduler.drainCommandsForEndpoint('ep_lock');
    expect(expired.ready).toHaveLength(0);
    expect(expired.expired.map((c) => c.id)).toEqual(['stale-unlock']);
  });

  it('indexes automations by (endpointId, property) and prevents cyclic cascades', async () => {
    const executed: string[] = [];
    const env: AutomationExecutorEnvironment = {
      getEndpointState: () => undefined,
      now: () => new Date(),
      executeDeviceCommand: async (_ep, _cap, cmd) => {
        executed.push(cmd);
      },
      activateScene: async () => undefined,
      callScript: async () => undefined,
      sendNotification: async () => undefined,
    };

    const engine = new LocalAutomationEngine(env, { maxCascadeDepth: 3 });
    for (let i = 0; i < 20; i++) {
      engine.registerRule({
        schemaVersion: 1,
        id: `rule_power_${i}`,
        name: `Power ${i}`,
        enabled: true,
        mode: 'parallel',
        triggers: [{ type: 'state', endpointId: 'ep_plug_1', property: 'power', to: 'on' }],
        actions: [
          {
            type: 'action',
            action: {
              kind: 'device_command',
              payload: { endpointId: 'ep_light', capability: 'power', command: 'turn_on' },
            },
          },
        ],
      });
    }
    engine.registerRule({
      schemaVersion: 1,
      id: 'rule_watt_spike',
      name: 'Watt spike',
      enabled: true,
      mode: 'parallel',
      triggers: [
        { type: 'numeric_state', endpointId: 'ep_plug_1', property: 'power_w', above: 100 },
      ],
      actions: [
        {
          type: 'action',
          action: {
            kind: 'device_command',
            payload: { endpointId: 'ep_light', capability: 'power', command: 'turn_off' },
          },
        },
      ],
    });

    // Noisy voltage telemetry on `ep_plug_1` skips all 20 power rules and the power_w rule!
    await engine.dispatch({ type: 'state', endpointId: 'ep_plug_1', property: 'voltage', to: 231 });
    await engine.dispatch({
      type: 'numeric_state',
      endpointId: 'ep_plug_1',
      property: 'voltage',
      value: 231,
    });
    const metrics = engine.getIndexMetrics();
    expect(metrics.candidatesEvaluated).toBe(0);
    expect(metrics.evaluationsSkippedByPropIndex).toBeGreaterThanOrEqual(21);

    // Canonical `on_off` matches `power` alias cleanly.
    await engine.dispatch({ type: 'state', endpointId: 'ep_plug_1', property: 'on_off', to: true });
    expect(executed).toHaveLength(20);
  });

  it('covers 100% of UNIFIED_INTEGRATION_CATALOG in INTEGRATION_SYNC_MATRIX and coordinates discovery', async () => {
    expect(INTEGRATION_SYNC_MATRIX.length).toBe(UNIFIED_INTEGRATION_CATALOG.length);
    for (const item of UNIFIED_INTEGRATION_CATALOG) {
      const profile = getIntegrationSyncProfile(item.id);
      expect(profile).toBeDefined();
    }

    let nowMs = 100;
    const sched = new HausNetworkScheduler({ now: () => nowMs });
    const disc = new UnifiedDiscoveryCoordinator({
      now: () => nowMs,
      minActiveScanCooldownMs: 10_000,
    });
    const passive = disc.ingestPassiveAnnouncement({
      id: 'shelly-1',
      integrationId: 'shelly',
      protocol: 'mdns',
      address: '192.168.4.50',
      port: 80,
    });
    expect(passive.changedAddress).toBe(false);
    const s1 = await disc.requestActiveScan(sched, 'mdns', 'shelly', async () => 1, false);
    const s2 = await disc.requestActiveScan(sched, 'mdns', 'govee', async () => 1, false);
    expect(s1.executed).toBe(true);
    expect(s2.executed).toBe(false);
    expect(disc.getStats().suppressedDuplicateScans).toBe(1);

    nowMs += 200_000;
    disc.markNetworkChanged();
    const moved = disc.ingestPassiveAnnouncement({
      id: 'shelly-1',
      integrationId: 'shelly',
      protocol: 'mdns',
      address: '192.168.4.55',
      port: 80,
    });
    expect(moved.changedAddress).toBe(true);
  });
});
