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
import type { PhysicalMediaDevice } from '@haus/core/media';
import { generateEphemeralMediaSecret } from '@haus/media';
import { startProductionMediaRouteExecution } from '../../src/media/route-executor.js';
import { MediaSenderSessionPool } from '../../src/media/sender-pool.js';
import { HubRouteSyncManager } from '../../src/media/sync-engine.js';

const WORKER_SCRIPT = fileURLToPath(new URL('./sync-receiver-worker.mjs', import.meta.url));

interface SpawnedWorker {
  readonly port: number;
  readonly getStats: () => Promise<{
    renderedFrames: number;
    audioFramesSeen: number;
    lastPtsUs: number;
    bufferLatencyMs: number;
  }>;
  readonly stop: () => Promise<void>;
}

async function spawnWorker(opts: {
  sessionId: string;
  secret: string;
  bufferMs: number;
}): Promise<SpawnedWorker> {
  const proc: ChildProcessWithoutNullStreams = spawn(process.execPath, [WORKER_SCRIPT], {
    env: {
      ...process.env,
      WORKER_SESSION_ID: opts.sessionId,
      WORKER_SECRET: opts.secret,
      WORKER_BUFFER_MS: String(opts.bufferMs),
      WORKER_TELEMETRY_ENABLED: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: proc.stdout });
  let resolveReady!: (port: number) => void;
  let rejectReady!: (err: Error) => void;
  let resolveStats: ((data: Record<string, unknown>) => void) | undefined;
  const readyPromise = new Promise<number>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });
  proc.once('error', rejectReady);
  proc.once('exit', (code) => rejectReady(new Error(`receiver_exited_before_ready:${code}`)));
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.type === 'ready' && typeof msg.port === 'number') resolveReady(msg.port);
      else if (msg.type === 'stats') {
        resolveStats?.(msg);
        resolveStats = undefined;
      }
    } catch {
      // Ignore non-JSON stdout lines
    }
  });
  const port = await readyPromise;
  return {
    port,
    getStats: () =>
      new Promise((res) => {
        resolveStats = res as never;
        proc.stdin.write(`${JSON.stringify({ cmd: 'stats' })}\n`);
      }),
    stop: async () => {
      rl.close();
      proc.stdin.end();
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 40));
    },
  };
}

function makeDevice(
  id: string,
  name: string,
  protocol: 'physical' | 'haus-native' | 'cast',
  host: string,
  port: number,
): PhysicalMediaDevice {
  const now = Date.now();
  return {
    id,
    homeId: 'home-1',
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
    preferredProtocol: protocol,
    endpoints: [
      {
        endpointId: `${id}:${protocol}`,
        physicalDeviceId: id,
        protocol,
        displayName: name,
        scope: 'home-existing',
        addresses: [host],
        port,
        discoveringHubIds: ['hub-main'],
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

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop();
    if (fn) await fn().catch(() => undefined);
  }
});

describe('Real-time continuity, zero-headroom single target & calibration-free sync', () => {
  it('keeps single-destination routes at 0ms compensation delay and smooths noisy Cast/DLNA polls', () => {
    const fastDevice = makeDevice('phys:single', 'Single Desk DAC', 'physical', '127.0.0.1', 0);

    const sync = new HubRouteSyncManager({
      routeId: 'route-single',
      coordinatorHubId: 'hub-main',
      targets: [fastDevice],
      playbackMode: 'automatic',
    });

    // Single speaker must NEVER suffer multi-speaker safety headroom delay.
    expect(sync.controller.getEndpointDelayMs('phys:single:physical')).toBe(0);

    const castDevice = makeDevice('phys:cast', 'Cast Kitchen', 'cast', '192.168.1.55', 8009);
    const multiSync = new HubRouteSyncManager({
      routeId: 'route-jitter',
      coordinatorHubId: 'hub-main',
      targets: [fastDevice, castDevice],
      playbackMode: 'automatic',
    });
    const baseDelay = multiSync.controller.getEndpointDelayMs('phys:single:physical');
    for (let i = 0; i < 6; i++) {
      multiSync.handleSinkTimingFeedback({
        kind: 'media-position',
        deviceId: castDevice.id,
        protocol: 'cast',
        mediaPositionSec: i + (i % 2 === 0 ? 0.0 : 0.02),
        expectedMediaPositionSec: i + (i % 2 === 0 ? 0.35 : 0.37),
        isHardwareDacTimestamp: false,
        source: 'cast-status-poller',
        observedAtMs: 10_000 + i * 1000,
      });
    }
    const afterDelay = multiSync.controller.getEndpointDelayMs('phys:single:physical');
    expect(Math.abs(afterDelay - baseDelay)).toBeLessThan(120);
  });

  it('streams continuous 20ms stereo sine across two calibration-free OS receivers and aligns timing automatically', async () => {
    const secretA = generateEphemeralMediaSecret();
    const secretB = generateEphemeralMediaSecret();
    const workerFast = await spawnWorker({ sessionId: 'dev-fast', secret: secretA, bufferMs: 25 });
    const workerSlow = await spawnWorker({ sessionId: 'dev-slow', secret: secretB, bufferMs: 220 });
    cleanup.push(() => workerFast.stop(), () => workerSlow.stop());

    const devFast = makeDevice('dev-fast', 'Fast Speaker', 'haus-native', '127.0.0.1', workerFast.port);
    const devSlow = makeDevice('dev-slow', 'Slow Speaker', 'haus-native', '127.0.0.1', workerSlow.port);

    const pool = new MediaSenderSessionPool({ defaultSharedSecret: secretA });
    pool.registerPeerTransportSecret('dev-fast', 'dev-fast', secretA);
    pool.registerPeerTransportSecret('dev-slow', 'dev-slow', secretB);
    cleanup.push(() => pool.destroy());

    const handle = await startProductionMediaRouteExecution({
      routeId: 'route-cont-sync',
      coordinatorHubId: 'hub-main',
      sourceLabel: 'Haus Audio',
      targets: [devFast, devSlow],
      senderPool: pool,
    });
    handle.setPlaybackMode('automatic');
    cleanup.push(() => handle.stop());

    // Stream ~1.8 seconds in 20ms real-time batches (960 frames per chunk).
    const chunkFrames = 960;
    const startWallMs = performance.now();
    let totalSentFrames = 0;
    for (let block = 0; block < 90; block++) {
      const pcm = new Float32Array(chunkFrames * 2);
      for (let f = 0; f < chunkFrames; f++) {
        const s = 0.4 * Math.sin((2 * Math.PI * 440 * (totalSentFrames + f)) / 48_000);
        pcm[f * 2] = s;
        pcm[f * 2 + 1] = s;
      }
      await handle.feedInterleaved(pcm, 2, Math.round((totalSentFrames / 48_000) * 1_000_000));
      totalSentFrames += chunkFrames;
      const targetMs = startWallMs + (block + 1) * 18;
      const waitMs = targetMs - performance.now();
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    }
    await new Promise((r) => setTimeout(r, 200));

    const snapBeforeSwitch = handle.getSyncTelemetry();
    const fastEp = snapBeforeSwitch.endpoints.find((e) => e.physicalDeviceId === 'dev-fast');
    const slowEp = snapBeforeSwitch.endpoints.find((e) => e.physicalDeviceId === 'dev-slow');

    const lowLatSnap = handle.setPlaybackMode('low-latency');
    expect(lowLatSnap.playbackMode).toBe('low-latency');

    const [statsFast, statsSlow] = await Promise.all([workerFast.getStats(), workerSlow.getStats()]);
    expect(statsFast.audioFramesSeen).toBeGreaterThanOrEqual(80);
    expect(statsSlow.audioFramesSeen).toBeGreaterThanOrEqual(80);
    expect(statsFast.renderedFrames).toBeGreaterThan(20_000);
    expect(statsSlow.renderedFrames).toBeGreaterThan(20_000);

    // Calibration-free runtime telemetry from slower buffer (220ms vs 25ms)
    // automatically compensates the faster destination without manual acoustic calibration.
    expect((fastEp?.compensationDelayMs ?? 0)).toBeGreaterThan((slowEp?.compensationDelayMs ?? 0) + 80);
    expect(handle.getSyncFeedbackStats().totalFeedbackEvents).toBeGreaterThan(5);
  });
});
