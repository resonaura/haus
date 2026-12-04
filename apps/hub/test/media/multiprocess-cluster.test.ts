/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
  float32ToBytesLE,
  generateEphemeralMediaSecret,
} from '@haus/media';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = join(HERE, 'hub-cluster-worker.ts');

interface SpawnedHubProcess {
  readonly child: ChildProcess;
  readonly pid: number;
  readonly hubId: string;
  readonly homeId: string;
  readonly url: string;
  readonly dataDir: string;
  readonly publicIdentity: Record<string, unknown>;
  readonly rpc: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readonly killHard: () => Promise<void>;
  readonly shutdown: () => Promise<void>;
}

function makeSineStereoInterleaved(freqHz: number, frames: number, sr = 48000): Float32Array {
  const out = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    const v = Math.sin((2 * Math.PI * freqHz * i) / sr) * 0.5;
    out[i * 2] = v;
    out[i * 2 + 1] = v;
  }
  return out;
}

function goertzelMag(interleaved: Float32Array, targetHz: number, sr = 48000): number {
  const frames = Math.floor(interleaved.length / 2);
  if (frames === 0) return 0;
  const k = Math.round((frames * targetHz) / sr);
  const w = (2 * Math.PI * k) / frames;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < frames; i++) {
    const s0 = interleaved[i * 2]! + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.sqrt(Math.max(0, power)) / (frames / 2);
}

async function spawnHubProcess(opts: {
  readonly hubId: string;
  readonly homeId: string;
  readonly dataDir: string;
  readonly fenced?: boolean;
}): Promise<SpawnedHubProcess> {
  const child = spawn(process.execPath, [WORKER_SCRIPT], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      WORKER_HUB_ID: opts.hubId,
      WORKER_HOME_ID: opts.homeId,
      WORKER_HUB_NAME: `Hub ${opts.hubId}`,
      WORKER_DATA_DIR: opts.dataDir,
      WORKER_FENCED: opts.fenced ? '1' : '0',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const pending = new Map<string, (msg: Record<string, unknown>) => void>();
  let readyResolve!: (msg: Record<string, unknown>) => void;
  let readyReject!: (err: Error) => void;
  const readyPromise = new Promise<Record<string, unknown>>((res, rej) => {
    readyResolve = res;
    readyReject = rej;
  });

  let stderrBuf = '';
  child.stderr?.on('data', (d: Buffer) => {
    stderrBuf += d.toString('utf8');
  });
  child.once('exit', (code, sig) => {
    readyReject(new Error(`worker_exited:${code ?? sig}:${stderrBuf.slice(-400)}`));
    for (const fn of pending.values()) fn({ ok: false, error: 'worker_exited' });
    pending.clear();
  });

  const rl = createInterface({ input: child.stdout! });
  rl.on('line', (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) return;
    try {
      const msg = JSON.parse(trimmed) as Record<string, unknown>;
      if (msg.type === 'ready') readyResolve(msg);
      else if (msg.type === 'reply' && typeof msg.reqId === 'string') {
        const cb = pending.get(msg.reqId);
        if (cb) {
          pending.delete(msg.reqId);
          cb(msg);
        }
      }
    } catch {
      // Ignore non-JSON startup logs
    }
  });

  const ready = await readyPromise;
  let seq = 0;
  const rpc = (payload: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const reqId = `r-${++seq}`;
      pending.set(reqId, resolve);
      child.stdin?.write(`${JSON.stringify({ ...payload, reqId })}\n`);
    });

  return {
    child,
    pid: Number(ready.pid),
    hubId: String(ready.hubId),
    homeId: String(ready.homeId),
    url: String(ready.url),
    dataDir: opts.dataDir,
    publicIdentity: ready.publicIdentity as Record<string, unknown>,
    rpc,
    async killHard() {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((res) => child.once('exit', () => res()));
        child.kill('SIGKILL');
        await exited;
      }
    },
    async shutdown() {
      if (child.exitCode === null && child.signalCode === null) {
        await Promise.race([
          rpc({ op: 'shutdown' }),
          new Promise((r) => setTimeout(r, 1500)),
        ]);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    },
  };
}

describe('@haus/hub — Genuine Multi-Process OS Cluster Execution, Signed Revocation, Failover & Remote Scenarios', () => {
  const dirs: string[] = [];
  const procs: SpawnedHubProcess[] = [];
  const servers: HausMediaTransportServer[] = [];

  afterEach(async () => {
    while (procs.length > 0) await procs.pop()?.shutdown().catch(() => undefined);
    while (servers.length > 0) await servers.pop()?.stop().catch(() => undefined);
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('executes encrypted PCM, signed cross-process revocation (measured latency), spoof rejection, lease fail-closed, SIGKILL failover, and remote isolation across two independent OS Hub processes', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'haus-hub-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'haus-hub-b-'));
    dirs.push(dirA, dirB);

    const hubA = await spawnHubProcess({ hubId: 'hub-primary-a', homeId: 'home-cluster-1', dataDir: dirA });
    const hubB = await spawnHubProcess({ hubId: 'hub-standby-b', homeId: 'home-cluster-1', dataDir: dirB });
    procs.push(hubA, hubB);

    // Proof: genuinely two independent OS processes on separate ports and data directories
    expect(hubA.pid).not.toBe(hubB.pid);
    expect(hubA.url).not.toBe(hubB.url);

    // Mutually enroll Ed25519 public identities + shared HMAC channel secret
    const clusterSecret = randomBytes(32).toString('hex');
    const regPeerA = await hubA.rpc({
      op: 'register-peer',
      peerHubId: hubB.hubId,
      peerHomeId: hubB.homeId,
      peerUrl: hubB.url,
      publicIdentity: hubB.publicIdentity,
      channelSecret: clusterSecret,
    });
    expect(regPeerA.ok, JSON.stringify(regPeerA)).toBe(true);
    const regPeerB = await hubB.rpc({
      op: 'register-peer',
      peerHubId: hubA.hubId,
      peerHomeId: hubA.homeId,
      peerUrl: hubA.url,
      publicIdentity: hubA.publicIdentity,
      channelSecret: clusterSecret,
    });
    expect(regPeerB.ok, JSON.stringify(regPeerB)).toBe(true);

    // Shared isolated AES-256-GCM audio sink
    const sinkSecret = generateEphemeralMediaSecret();
    const receivedPcm: Float32Array[] = [];
    const sink = new HausMediaTransportServer({
      sessionId: 'cluster-narnia-sink',
      sharedSecret: sinkSecret,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) receivedPcm.push(bytesLEToFloat32(f.payload));
      },
    });
    const sinkAddr = await sink.start();
    servers.push(sink);

    const regA = await hubA.rpc({
      op: 'register-sink',
      entityId: 'media_player.narnia_sink',
      name: 'Narnia Sink',
      port: sinkAddr.port,
      secret: sinkSecret,
      sessionId: 'cluster-narnia-sink',
    });
    const regB = await hubB.rpc({
      op: 'register-sink',
      entityId: 'media_player.narnia_sink',
      name: 'Narnia Sink',
      port: sinkAddr.port,
      secret: sinkSecret,
      sessionId: 'cluster-narnia-sink',
    });
    const deviceId = String(regB.deviceId);
    expect(String(regA.deviceId)).toBe(deviceId);

    const memberHeaders = { authorization: 'Bearer member-token-1', 'content-type': 'application/json' };
    const adminHeaders = { authorization: 'Bearer cluster-admin-token', 'content-type': 'application/json' };

    // 1. Client starts BOTH an active playback route AND an Intercom call on Hub B (Process B)
    const startRouteB = await fetch(`${hubB.url}/api/media/routes`, {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({
        sourceKind: 'client-system-audio',
        sourceLabel: 'Member Remote Stream',
        destinationDeviceIds: [deviceId],
        controllerIsRemote: true,
      }),
    });
    const startRouteBody = await startRouteB.text();
    expect(startRouteB.status, startRouteBody).toBe(201);
    const routeB = JSON.parse(startRouteBody) as { routeId: string };

    const startCallB = await fetch(`${hubB.url}/api/media/intercom/calls`, {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({
        sourceEndpointId: 'client-laptop',
        destinationIds: [`hub:${hubB.hubId}`],
        mode: 'announce',
        explicitMicrophoneConsent: true,
      }),
    });
    expect(startCallB.status, await startCallB.clone().text()).toBe(201);

    // Send real 440 Hz PCM into Hub B over HTTP -> encrypted AES-256-GCM to sink
    const tone440 = makeSineStereoInterleaved(440, 480);
    const pcmResB = await fetch(`${hubB.url}/api/media/routes/${routeB.routeId}/pcm`, {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({
        samplesBase64: Buffer.from(float32ToBytesLE(tone440)).toString('base64'),
        channels: 2,
        ptsUs: 10_000,
      }),
    });
    expect(pcmResB.status).toBe(200);
    await new Promise((r) => setTimeout(r, 80));
    expect(receivedPcm.length).toBeGreaterThanOrEqual(1);
    // Compare against the required 12 ms startup envelope, including its actual sample effect.
    const startupReference = tone440.map((sample, index) => sample * (1 - Math.exp(-(Math.floor(index / 2) + 1) / (48000 * 0.012))));
    expect(goertzelMag(receivedPcm.at(-1)!, 440)).toBeCloseTo(goertzelMag(startupReference, 440), 5);

    // 2. Spoofed / unsigned / wrong-home revocation sent directly to Hub B MUST fail with HTTP 403
    const spoofed = await fetch(`${hubB.url}/api/media/peer/revoke`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-haus-hub-id': hubA.hubId,
        'x-haus-recipient-id': hubB.hubId,
        'x-haus-home-id': 'home-evil-attacker',
      },
      body: JSON.stringify({ clientId: 'client-family-1' }),
    });
    expect(spoofed.status).toBe(403);
    const stateBeforeRevoke = await hubB.rpc({ op: 'inspect' });
    expect(stateBeforeRevoke.activeRoutes, JSON.stringify(stateBeforeRevoke)).toBe(1);
    expect(stateBeforeRevoke.activeIntercomCalls).toBe(1);

    // 3. Genuine revocation on Hub A (Process A) propagates over Ed25519+HMAC HTTP to Hub B (Process B)
    const revReport = await hubA.rpc({ op: 'revoke-client', clientId: 'client-family-1' });
    const revocationLatencyMs = Number(revReport.elapsedMs);
    expect(revReport.ok).toBe(true);
    expect(revReport.report, JSON.stringify(revReport)).toEqual({
      attempted: 1,
      delivered: 1,
      failedPeerIds: [],
    });
    expect(revocationLatencyMs).toBeLessThan(2000);
    console.info(
      `[multiprocess-cluster] hubA(pid=${hubA.pid}) -> hubB(pid=${hubB.pid}) signed Ed25519+HMAC revocation latency: ${revocationLatencyMs}ms report=${JSON.stringify(revReport.report)}`,
    );

    const stateAfterRevoke = await hubB.rpc({ op: 'inspect' });
    expect(stateAfterRevoke.activeRoutes).toBe(0);
    expect(stateAfterRevoke.activeIntercomCalls).toBe(0);

    // Subsequent PCM upload to revoked route on Hub B fails immediately
    const postRevokePcm = await fetch(`${hubB.url}/api/media/routes/${routeB.routeId}/pcm`, {
      method: 'POST',
      headers: memberHeaders,
      body: JSON.stringify({
        samplesBase64: Buffer.from(float32ToBytesLE(tone440)).toString('base64'),
        channels: 2,
        ptsUs: 20_000,
      }),
    });
    expect(postRevokePcm.status).toBeGreaterThanOrEqual(400);

    // 4. Autonomous/partitioned route lease expiration (ZERO incoming PCM!) fails closed automatically
    await hubB.rpc({ op: 'drop-peer-url', peerHubId: hubA.hubId }); // simulate partition
    const shortLeaseRes = await fetch(`${hubB.url}/api/media/routes`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        sourceKind: 'home-device',
        sourceLabel: 'Autonomous Home Stream',
        destinationDeviceIds: [deviceId],
        controllerIsRemote: true,
        authLeaseTtlMs: 900,
      }),
    });
    expect(shortLeaseRes.status).toBe(201);
    const autoRoute = (await shortLeaseRes.json()) as {
      routeId: string;
      executionPlan: { survivesControllerDisconnect: boolean; scenario: string };
    };
    // Section 5.4: Remote controller managing home-to-home playback never relays audio through itself
    expect(autoRoute.executionPlan.survivesControllerDisconnect).toBe(true);

    // Wait past lease expiry with ZERO PCM sent -> periodic reaper tears it down fail-closed!
    await new Promise((r) => setTimeout(r, 2200));
    const afterLeaseExpiry = await hubB.rpc({ op: 'inspect' });
    expect(afterLeaseExpiry.activeRoutes).toBe(0);

    // 5. Primary Hub OS crash (SIGKILL) -> Standby Hub B takes over -> Respawned fenced Hub A cannot duplicate playback
    const primaryStart = await fetch(`${hubA.url}/api/media/routes`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        sourceKind: 'client-media',
        sourceLabel: 'Primary Stream',
        destinationDeviceIds: [deviceId],
      }),
    });
    expect(primaryStart.status).toBe(201);
    const primaryRoute = (await primaryStart.json()) as { routeId: string };
    await fetch(`${hubA.url}/api/media/routes/${primaryRoute.routeId}/pcm`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        samplesBase64: Buffer.from(float32ToBytesLE(tone440)).toString('base64'),
        channels: 2,
        ptsUs: 30_000,
      }),
    });

    // Hard crash Primary Hub A OS process!
    await hubA.killHard();
    expect(hubA.child.signalCode).toBe('SIGKILL');

    // Standby Hub B takes over cleanly and streams 880 Hz PCM
    const failoverStart = await fetch(`${hubB.url}/api/media/routes`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        sourceKind: 'client-media',
        sourceLabel: 'Failover Standby Stream',
        destinationDeviceIds: [deviceId],
      }),
    });
    expect(failoverStart.status).toBe(201);
    const failoverRoute = (await failoverStart.json()) as { routeId: string };
    const tone880 = makeSineStereoInterleaved(880, 480);
    const pcmBeforeFailover = receivedPcm.length;
    await fetch(`${hubB.url}/api/media/routes/${failoverRoute.routeId}/pcm`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        samplesBase64: Buffer.from(float32ToBytesLE(tone880)).toString('base64'),
        channels: 2,
        ptsUs: 50_000,
      }),
    });
    const failoverDeadline = Date.now() + 2_000;
    while (receivedPcm.length <= pcmBeforeFailover && Date.now() < failoverDeadline)
      await new Promise((r) => setTimeout(r, 10));
    expect(receivedPcm.length).toBeGreaterThan(pcmBeforeFailover);
    const failoverReference = tone880.map(
      (sample, index) =>
        sample * (1 - Math.exp(-(Math.floor(index / 2) + 1) / (48000 * 0.012))),
    );
    expect(goertzelMag(receivedPcm.at(-1)!, 880)).toBeCloseTo(
      goertzelMag(failoverReference, 880),
      5,
    );

    // Respawn stale Primary Hub A in fenced state -> MUST refuse new route creation (zero duplicate playback!)
    const staleHubA = await spawnHubProcess({
      hubId: 'hub-primary-a',
      homeId: 'home-cluster-1',
      dataDir: dirA,
      fenced: true,
    });
    procs.push(staleHubA);
    await staleHubA.rpc({
      op: 'register-sink',
      entityId: 'media_player.narnia_sink',
      name: 'Narnia Sink',
      port: sinkAddr.port,
      secret: sinkSecret,
      sessionId: 'cluster-narnia-sink',
    });
    const staleAttempt = await fetch(`${staleHubA.url}/api/media/routes`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        sourceKind: 'client-media',
        sourceLabel: 'Stale Duplicate Attempt',
        destinationDeviceIds: [deviceId],
      }),
    });
    expect(staleAttempt.status).toBeGreaterThanOrEqual(400);

    // 6. Overlapping private IP (192.168.1.50) client-local nearby device stays isolated from home registry
    await hubB.rpc({ op: 'ingest-nearby', endpointStableId: 'hotel-ap-01', name: 'Hotel Bedroom Speaker' });
    const partitioned = await hubB.rpc({ op: 'inspect' });
    expect(partitioned.homeExistingCount).toBe(1);
    expect(partitioned.nearbyLocalCount).toBe(1);
  }, 30_000);
});
