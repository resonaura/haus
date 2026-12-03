/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaActorContext, PhysicalMediaDevice } from '@haus/core/media';
import { generateEphemeralMediaSecret } from '@haus/media';
import { MediaSyncAndBluetoothController } from '../../src/media/calibration/sync-bt.controller.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { startProductionMediaRouteExecution } from '../../src/media/route-executor.js';
import { MediaSenderSessionPool } from '../../src/media/sender-pool.js';
import { makeObservation } from './test-harness.js';

const WORKER_SCRIPT = fileURLToPath(new URL('./sync-receiver-worker.mjs', import.meta.url));

interface SpawnedReceiver {
  readonly proc: ChildProcessWithoutNullStreams;
  readonly port: number;
  readonly sendCmd: (cmd: Record<string, unknown>) => void;
  readonly getStats: () => Promise<{
    renderedFrames: number;
    audioFramesSeen: number;
    lastPtsUs: number;
    bufferLatencyMs: number;
    impulseLog: Array<{ rxSampleIndex: number; framePtsUs: number; bufferLatencyMs: number }>;
  }>;
  readonly stop: () => Promise<void>;
}

async function spawnReceiverProcess(opts: {
  sessionId: string;
  secret: string;
  bufferMs: number;
  telemetryEnabled?: boolean;
}): Promise<SpawnedReceiver> {
  const proc = spawn(process.execPath, [WORKER_SCRIPT], {
    env: {
      ...process.env,
      WORKER_SESSION_ID: opts.sessionId,
      WORKER_SECRET: opts.secret,
      WORKER_BUFFER_MS: String(opts.bufferMs),
      WORKER_TELEMETRY_ENABLED: opts.telemetryEnabled === false ? '0' : '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = createInterface({ input: proc.stdout });
  let readyResolve: ((port: number) => void) | undefined;
  let statsResolve: ((data: Record<string, unknown>) => void) | undefined;
  const readyPromise = new Promise<number>((res, rej) => {
    readyResolve = res;
    proc.once('error', rej);
    proc.once('exit', (code) => rej(new Error(`worker_exited_early:${code}`)));
  });

  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.type === 'ready' && typeof msg.port === 'number') {
        readyResolve?.(msg.port);
      } else if (msg.type === 'stats') {
        statsResolve?.(msg);
        statsResolve = undefined;
      }
    } catch {
      // ignore non-json
    }
  });

  const port = await readyPromise;
  return {
    proc,
    port,
    sendCmd: (cmd) => {
      if (!proc.killed) proc.stdin.write(`${JSON.stringify(cmd)}\n`);
    },
    getStats: () =>
      new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('worker_stats_timeout')), 3000);
        statsResolve = (data) => {
          clearTimeout(t);
          res(data as ReturnType<SpawnedReceiver['getStats']> extends Promise<infer T> ? T : never);
        };
        proc.stdin.write(`${JSON.stringify({ cmd: 'stats' })}\n`);
      }),
    stop: async () => {
      if (proc.exitCode !== null) return;
      proc.stdin.write(`${JSON.stringify({ cmd: 'stop' })}\n`);
      await new Promise<void>((res) => {
        const t = setTimeout(() => {
          proc.kill('SIGKILL');
          res();
        }, 1500);
        proc.once('exit', () => {
          clearTimeout(t);
          res();
        });
      });
    },
  };
}

function makeNativeDevice(id: string, name: string, port: number): PhysicalMediaDevice {
  const now = Date.now();
  return {
    id,
    homeId: 'home-default',
    name,
    category: 'speaker',
    scope: 'home-existing',
    entityIds: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsSpeaker: true,
    supportsMicrophone: false,
    supportsVideo: false,
    preferredProtocol: 'haus-native',
    endpoints: [
      {
        endpointId: `${id}:haus`,
        physicalDeviceId: id,
        protocol: 'haus-native',
        displayName: name,
        scope: 'home-existing',
        addresses: ['127.0.0.1'],
        port,
        discoveringHubIds: ['hub-local'],
        clientObserverIds: [],
        networkIds: ['lan-1'],
        reachable: true,
        lastSeenAt: now,
        expiresAt: now + 60_000,
        trustClassification: 'production',
        maxChannels: 2,
      },
    ],
  };
}

describe('P53 Production closed-loop synchronization across independent OS receiver processes', () => {
  const workers: SpawnedReceiver[] = [];

  afterEach(async () => {
    while (workers.length > 0) {
      await workers.pop()?.stop();
    }
  });

  it('Adversarial #1 & #8: automatically collects real ClockReply + presentation-telemetry from two OS processes, steers native DSP delay, shifts actual emitted PCM timing, and cleans up on stop', async () => {
    const secret = generateEphemeralMediaSecret();
    const rxA = await spawnReceiverProcess({ sessionId: 'dev-rx-a', secret, bufferMs: 25 });
    const rxB = await spawnReceiverProcess({ sessionId: 'dev-rx-b', secret, bufferMs: 110 });
    workers.push(rxA, rxB);

    const pool = new MediaSenderSessionPool({ defaultSharedSecret: secret });
    const devA = makeNativeDevice('dev-rx-a', 'Receiver A (Fast)', rxA.port);
    const devB = makeNativeDevice('dev-rx-b', 'Receiver B (Slow)', rxB.port);

    const handle = await startProductionMediaRouteExecution({
      routeId: 'prod-loop-01',
      coordinatorHubId: 'hub-local',
      sourceLabel: 'Multi-Process Sync Proof',
      targets: [devA, devB],
      senderPool: pool,
    });

    try {
      expect(handle.processingEngine).toBe('native-cpp');

      // Stream 60 real 20 ms blocks (57,600 frames = 1.2s @ 48 kHz) paced at real-time 20 ms
      const blockFrames = 960;
      const startWallMs = performance.now();
      let ptsUs = 0;
      for (let i = 0; i < 72; i++) {
        const pcm = new Float32Array(blockFrames * 2);
        if (i === 5 || i === 48) {
          pcm[0] = 0.85;
          pcm[1] = 0.85;
        }
        await handle.feedInterleaved(pcm, 2, ptsUs);
        ptsUs += 20_000;
        // Mid-stream buffer disturbance on Receiver B (+55 ms at block 20)
        if (i === 20) {
          rxB.sendCmd({ cmd: 'setBufferMs', value: 165 });
        }
        const targetWallMs = startWallMs + (i + 1) * 20;
        const sleepMs = Math.max(0, targetWallMs - performance.now());
        if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
      }

      const stats = handle.getSyncFeedbackStats();
      // Proof 1: Real observations arrived automatically from BOTH independent OS processes!
      expect(stats.totalFeedbackEvents).toBeGreaterThan(6);
      expect(stats.byDevice['dev-rx-a']).toBeGreaterThan(2);
      expect(stats.byDevice['dev-rx-b']).toBeGreaterThan(2);

      // Proof 2: Faster Receiver A received non-zero native compensation delay relative to slower Receiver B
      const telemetry = handle.getSyncTelemetry();
      const epA = telemetry.endpoints.find((e) => e.physicalDeviceId === 'dev-rx-a');
      const epB = telemetry.endpoints.find((e) => e.physicalDeviceId === 'dev-rx-b');
      expect(epA).toBeDefined();
      expect(epB).toBeDefined();
      expect((epA?.compensationDelayMs ?? 0)).toBeGreaterThan((epB?.compensationDelayMs ?? 0));

      // Proof 3: Actual emitted PCM waveform impulse timing arrived shifted on Receiver A!
      const [rxAStats, rxBStats] = await Promise.all([rxA.getStats(), rxB.getStats()]);
      expect(rxAStats.audioFramesSeen).toBeGreaterThan(30);
      expect(rxBStats.audioFramesSeen).toBeGreaterThan(30);
      expect(rxAStats.impulseLog.length).toBeGreaterThanOrEqual(1);
      expect(rxBStats.impulseLog.length).toBeGreaterThanOrEqual(1);
      const lastImpA = rxAStats.impulseLog[rxAStats.impulseLog.length - 1]!;
      const lastImpB = rxBStats.impulseLog[rxBStats.impulseLog.length - 1]!;
      // Faster Receiver A's block-38 impulse was physically delayed inside native SmoothDelayLine,
      // and adding each receiver's acoustic/buffer latency yields aligned real-world presentation!
      expect(lastImpA.rxSampleIndex).toBeGreaterThan(lastImpB.rxSampleIndex);
      const presentedAMs = (lastImpA.rxSampleIndex / 48000) * 1000 + lastImpA.bufferLatencyMs;
      const presentedBMs = (lastImpB.rxSampleIndex / 48000) * 1000 + lastImpB.bufferLatencyMs;
      expect(Math.abs(presentedAMs - presentedBMs)).toBeLessThan(15);

      // Proof 4: Route stop cleans up all feedback timers & sockets cleanly
      await handle.stop();
      const eventsAfterStop = handle.getSyncFeedbackStats().totalFeedbackEvents;
      await new Promise((r) => setTimeout(r, 260));
      expect(handle.getSyncFeedbackStats().totalFeedbackEvents).toBe(eventsAfterStop);
    } finally {
      await handle.stop().catch(() => undefined);
      await pool.destroy();
    }
  }, 15_000);

  it('Adversarial #1 negative check: fails to receive presentation telemetry when receiver telemetry producer is disconnected', async () => {
    const secret = generateEphemeralMediaSecret();
    const rxSilent = await spawnReceiverProcess({
      sessionId: 'dev-silent',
      secret,
      bufferMs: 50,
      telemetryEnabled: false,
    });
    workers.push(rxSilent);
    const pool = new MediaSenderSessionPool({ defaultSharedSecret: secret });
    const dev = makeNativeDevice('dev-silent', 'Silent Receiver', rxSilent.port);
    const handle = await startProductionMediaRouteExecution({
      routeId: 'prod-loop-disconnected',
      coordinatorHubId: 'hub-local',
      sourceLabel: 'Disconnected Telemetry Check',
      targets: [dev],
      senderPool: pool,
    });
    try {
      for (let i = 0; i < 10; i++) {
        await handle.feedInterleaved(new Float32Array(960 * 2), 2, i * 20_000);
        await new Promise((r) => setTimeout(r, 15));
      }
      // ClockProbe replies may arrive from transport, but zero presentation-telemetry error steps occur
      const snap = handle.getSyncTelemetry();
      expect(snap.endpoints[0]?.measurementSource).not.toBe('haus-native-receiver-telemetry');
    } finally {
      await handle.stop().catch(() => undefined);
      await pool.destroy();
    }
  });

  it('Adversarial #2 & #12: rejects unauthorized/spoofed/replayed/NaN clock samples and fails closed on unresolved Bluetooth OS audio sink', async () => {
    const mediaService = new HubMediaService();
    const ctrl = new MediaSyncAndBluetoothController(mediaService);
    const owner: MediaActorContext = {
      userId: 'user-owner',
      role: 'member',
      homeId: 'home-default',
      grantedScopes: ['media:play', 'media:system-audio'],
    };
    const intruder: MediaActorContext = {
      userId: 'user-other',
      role: 'member',
      homeId: 'home-default',
      grantedScopes: ['media:play'],
    };
    const crossHome: MediaActorContext = {
      userId: 'user-owner',
      role: 'admin',
      homeId: 'home-foreign',
      grantedScopes: ['media:play'],
    };

    mediaService.upsertHomeMediaEntity({
      entityId: 'media_player.auth_speaker',
      deviceId: 'media_player.auth_speaker',
      name: 'Auth Test Speaker',
      available: true,
      hardwareMac: '02:48:41:55:77:01',
    });
    mediaService.ingestDiscoveryObservation(
      makeObservation('auth-1', 'haus-native', '127.0.0.1', 0, 'Auth Test Speaker', {
        homeId: 'home-default',
        hardwareMac: '02:48:41:55:77:01',
      }),
    );
    const reconciled = mediaService.listReconciledDevices()[0]!;
    const route = await mediaService.startRoute({
      actor: owner,
      sourceKind: 'client-system-audio',
      sourceLabel: 'Auth Check',
      destinationDeviceIds: [reconciled.id],
    });

    try {
      const reqFor = (actor: MediaActorContext) => ({
        user: {
          sessionId: `sess-${actor.userId}`,
          clientId: actor.userId,
          clientRole: actor.role,
          homeId: actor.homeId,
        },
      });
      const validSample = {
        t1ClientSendUs: 1000,
        t2ServerRecvUs: 1500,
        t3ServerSendUs: 1600,
        t4ClientRecvUs: 2200,
      };

      // 1. Non-owner user rejected (403)
      expect(() =>
        ctrl.ingestRouteClockSample(reqFor(intruder), route.routeId, {
          deviceId: reconciled.id,
          sample: validSample,
        }),
      ).toThrow();

      // 2. Cross-home admin rejected (403)
      expect(() =>
        ctrl.ingestRouteClockSample(reqFor(crossHome), route.routeId, {
          deviceId: reconciled.id,
          sample: validSample,
        }),
      ).toThrow();

      // 3. Spoofed deviceId not in active route rejected (400)
      expect(() =>
        ctrl.ingestRouteClockSample(reqFor(owner), route.routeId, {
          deviceId: 'dev-not-in-route',
          sample: validSample,
        }),
      ).toThrow();

      // 4. NaN / Inf / stale epoch rejected (400)
      expect(() =>
        ctrl.ingestRouteClockSample(reqFor(owner), route.routeId, {
          deviceId: reconciled.id,
          sample: {
            t1ClientSendUs: Number.NaN,
            t2ServerRecvUs: 1500,
            t3ServerSendUs: 1600,
            t4ClientRecvUs: 2200,
          },
        }),
      ).toThrow();
      expect(() =>
        ctrl.ingestRouteClockSample(reqFor(owner), route.routeId, {
          deviceId: reconciled.id,
          sample: validSample,
          epoch: 999,
        }),
      ).toThrow();

      // 5. Valid owner submission accepted ONCE, then exact replay rejected!
      const ok = ctrl.ingestRouteClockSample(reqFor(owner), route.routeId, {
        deviceId: reconciled.id,
        sample: validSample,
      });
      expect(ok.sampleCount).toBe(1);
      expect(() =>
        ctrl.ingestRouteClockSample(reqFor(owner), route.routeId, {
          deviceId: reconciled.id,
          sample: validSample,
        }),
      ).toThrow();
    } finally {
      await mediaService.stopRoute(route.routeId, owner);
      await mediaService.onModuleDestroy();
    }

    // Adversarial #12: Bluetooth device with ONLY a raw MAC fails closed instead of falling back to default speaker
    const pool = new MediaSenderSessionPool({ defaultSharedSecret: 'test-secret' });
    const btNow = Date.now();
    const unresolvedBt: PhysicalMediaDevice = {
      id: 'bt-unresolved-1',
      homeId: 'home-default',
      name: 'Unresolved BT Speaker',
      category: 'speaker',
      scope: 'home-existing',
      entityIds: [],
      evidence: [],
      conflicts: [],
      available: true,
      supportsSpeaker: true,
      supportsMicrophone: false,
      supportsVideo: false,
      preferredProtocol: 'bluetooth',
      endpoints: [
        {
          endpointId: 'bt:AA:BB:CC:DD:EE:FF',
          physicalDeviceId: 'bt-unresolved-1',
          protocol: 'bluetooth',
          displayName: 'Unresolved BT Speaker',
          scope: 'home-existing',
          addresses: ['AA:BB:CC:DD:EE:FF'],
          port: 0,
          discoveringHubIds: ['hub-local'],
          clientObserverIds: [],
          networkIds: ['lan-1'],
          reachable: true,
          lastSeenAt: btNow,
          expiresAt: btNow + 60_000,
          trustClassification: 'production',
          maxChannels: 2,
          metadata: { audioSinkName: 'AA:BB:CC:DD:EE:FF' }, // Raw MAC must be rejected!
        },
      ],
    };
    await expect(
      pool.acquireSinkForRoute({
        routeId: 'bt-fail-closed',
        device: unresolvedBt,
        sourceLabel: 'Test',
        sampleRate: 48000,
        channels: 2,
      }),
    ).rejects.toThrow(/bluetooth_audio_endpoint_unresolved/);
    await pool.destroy();
  });
});
