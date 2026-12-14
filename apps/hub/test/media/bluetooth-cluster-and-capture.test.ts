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
import type { PhysicalMediaDevice } from '@haus/core/media';
import {
  HausMediaTransportServer,
  HausWirePacketKind,
  bytesLEToFloat32,
  generateEphemeralMediaSecret,
  probeHostDriverTiming,
} from '@haus/media';
import { HubBluetoothService } from '../../src/media/bluetooth.service.js';
import { HubMediaService } from '../../src/media/media.service.js';
import { HubRouteSyncManager } from '../../src/media/sync-engine.js';
import { makeObservation } from './test-harness.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKER_SCRIPT = join(HERE, 'hub-cluster-worker.ts');

interface SpawnedHub {
  readonly hubId: string;
  readonly url: string;
  readonly publicIdentity: Record<string, unknown>;
  readonly rpc: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  readonly shutdown: () => Promise<void>;
}

async function spawnHub(opts: { hubId: string; homeId: string; dataDir: string }): Promise<SpawnedHub> {
  const child = spawn(process.execPath, [WORKER_SCRIPT], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      WORKER_HUB_ID: opts.hubId,
      WORKER_HOME_ID: opts.homeId,
      WORKER_HUB_NAME: opts.hubId,
      WORKER_DATA_DIR: opts.dataDir,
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
  let errOut = '';
  child.stderr?.on('data', (d: Buffer) => {
    errOut += d.toString('utf8');
  });
  child.once('exit', (code) => {
    readyReject(new Error(`hub_worker_exit:${code}:${errOut.slice(-400)}`));
  });
  const rl = createInterface({ input: child.stdout! });
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (msg.type === 'ready') readyResolve(msg);
      else if (msg.type === 'reply' && typeof msg.reqId === 'string') {
        const fn = pending.get(msg.reqId);
        pending.delete(msg.reqId);
        fn?.(msg);
      }
    } catch {
      // ignore
    }
  });
  const ready = await readyPromise;
  let seq = 1;
  const rpc = (payload: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((res, rej) => {
      const reqId = `r-${seq++}`;
      const t = setTimeout(() => {
        pending.delete(reqId);
        rej(new Error(`rpc_timeout:${String(payload.op)}`));
      }, 5000);
      pending.set(reqId, (msg) => {
        clearTimeout(t);
        res(msg);
      });
      child.stdin?.write(`${JSON.stringify({ ...payload, reqId })}\n`);
    });
  return {
    hubId: opts.hubId,
    url: String(ready.url),
    publicIdentity: ready.publicIdentity as Record<string, unknown>,
    rpc,
    shutdown: async () => {
      await rpc({ op: 'shutdown' }).catch(() => undefined);
      if (child.exitCode === null) child.kill('SIGKILL');
    },
  };
}

describe('P53 Multi-process Bluetooth cluster ownership, Linux A2DP sink capture data plane, and driver timing', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('Adversarial #14: prevents two independent OS Hub processes from simultaneously claiming the same Bluetooth speaker over signed cluster RPC', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'haus-bt-hub-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'haus-bt-hub-b-'));
    cleanups.push(async () => {
      rmSync(dirA, { recursive: true, force: true });
      rmSync(dirB, { recursive: true, force: true });
    });

    const [hubA, hubB] = await Promise.all([
      spawnHub({ hubId: 'hub-bt-alpha', homeId: 'home-bt', dataDir: dirA }),
      spawnHub({ hubId: 'hub-bt-beta', homeId: 'home-bt', dataDir: dirB }),
    ]);
    cleanups.push(() => hubA.shutdown(), () => hubB.shutdown());

    const channelSecret = randomBytes(32).toString('hex');
    await Promise.all([
      hubA.rpc({
        op: 'register-peer',
        peerHubId: hubB.hubId,
        peerHomeId: 'home-bt',
        publicIdentity: hubB.publicIdentity,
        channelSecret,
        peerUrl: hubB.url,
      }),
      hubB.rpc({
        op: 'register-peer',
        peerHubId: hubA.hubId,
        peerHomeId: 'home-bt',
        publicIdentity: hubA.publicIdentity,
        channelSecret,
        peerUrl: hubA.url,
      }),
    ]);

    const speakerMac = 'AA:BB:CC:DD:EE:11';
    // 1. Hub A claims speaker -> succeeds and replicates lease over Ed25519+HMAC RPC to Hub B
    const claimA = (await hubA.rpc({ op: 'bt-connect', address: speakerMac })).result as {
      ok: boolean;
      lease?: { ownerHubId: string; leaseEpoch: number };
    };
    expect(claimA.ok).toBe(true);
    expect(claimA.lease?.ownerHubId).toBe('hub-bt-alpha');
    expect(claimA.lease?.leaseEpoch).toBe(1);

    // 2. Hub B attempts non-transfer claim on SAME speaker -> MUST FAIL CLOSED!
    const hijackB = (await hubB.rpc({ op: 'bt-connect', address: speakerMac })).result as {
      ok: boolean;
      reason: string;
    };
    expect(hijackB.ok).toBe(false);
    expect(hijackB.reason).toContain('owned_by');

    // 3. Explicit user transfer from Hub B succeeds with higher epoch and takes over cleanly
    const transferB = (
      await hubB.rpc({ op: 'bt-connect', address: speakerMac, explicitTransfer: true })
    ).result as {
      ok: boolean;
      lease?: { ownerHubId: string; leaseEpoch: number };
    };
    expect(transferB.ok).toBe(true);
    expect(transferB.lease?.ownerHubId).toBe('hub-bt-beta');
    expect((transferB.lease?.leaseEpoch ?? 0)).toBeGreaterThan(1);

    // 4. Hub A now reflects Hub B as sole owner and cannot hijack back without explicit transfer
    const leasesOnA = (await hubA.rpc({ op: 'bt-leases' })).leases as Array<{
      deviceAddress: string;
      ownerHubId: string;
    }>;
    expect(leasesOnA.find((l) => l.deviceAddress === speakerMac)?.ownerHubId).toBe('hub-bt-beta');
    const staleHijackA = (await hubA.rpc({ op: 'bt-connect', address: speakerMac })).result as {
      ok: boolean;
    };
    expect(staleHijackA.ok).toBe(false);
  }, 20_000);

  it('Adversarial #13: captures real OS child-process PCM from Linux bluez_input PipeWire node and delivers live audio into HubMediaService sink', async () => {
    const secret = generateEphemeralMediaSecret();
    const receivedFrames: Float32Array[] = [];
    const sinkSrv = new HausMediaTransportServer({
      sessionId: 'bt-target-sink',
      sharedSecret: secret,
      onFrame: (f) => {
        if (f.kind === HausWirePacketKind.AudioPcm) {
          receivedFrames.push(bytesLEToFloat32(f.payload));
        }
      },
    });
    const bound = await sinkSrv.start();
    cleanups.push(() => sinkSrv.stop());

    const media = new HubMediaService();
    const bt = new HubBluetoothService(undefined, media);
    cleanups.push(async () => {
      await bt.onModuleDestroy();
      await media.onModuleDestroy();
    });

    media.upsertHomeMediaEntity({
      entityId: 'media_player.narnia_bt_target',
      deviceId: 'narnia_bt_target',
      name: 'Narnia Target',
      roomId: 'narnia',
      roomName: 'Narnia',
      hardwareMac: '02:48:41:55:88:11',
      available: true,
    });
    media.ingestDiscoveryObservation(
      makeObservation('bt-tgt', 'haus-native', '127.0.0.1', bound.port, 'Narnia Target', {
        homeId: 'home-default',
        hardwareMac: '02:48:41:55:88:11',
      }),
    );
    const targetDev = media
      .listReconciledDevices()
      .find((d) => d.endpoints.some((e) => e.protocol === 'haus-native' && e.port === bound.port))!;
    expect(targetDev).toBeDefined();
    media.registerPeerTransportSecret(targetDev.id, 'bt-target-sink', secret);

    await bt.configureReceiver({
      enabled: true,
      acceptOnlyTrusted: true,
      targetDeviceIds: [targetDev.id],
    });
    bt.receiver.trustSourceDevice('AA:BB:CC:DD:EE:99', true);
    const connected = await bt.receiver.handleIncomingSourceConnected({
      sourceAddress: 'AA:BB:CC:DD:EE:99',
      sourceName: 'Test Phone A2DP',
      targetDeviceIds: [targetDev.id],
    });
    expect(connected.accepted).toBe(true);

    const pwDumpSample = JSON.stringify([
      {
        id: 77,
        info: {
          props: {
            'node.name': 'bluez_input.AA_BB_CC_DD_EE_99.a2dp_sink',
            'media.class': 'Stream/Input/Audio',
            'audio.rate': 48000,
            'audio.channels': 2,
          },
        },
      },
    ]);

    // Real OS child process simulating `pw-record --target=bluez_input... --format=f32 --raw -`
    let spawnedArgs: readonly string[] = [];
    const capState = await bt.startReceiverOsCapture({
      sourceAddress: 'AA:BB:CC:DD:EE:99',
      execRunner: async (file) =>
        file === 'pw-dump' ? { stdout: pwDumpSample, stderr: '' } : { stdout: '', stderr: '' },
      spawnImpl: (_cmd, args, opts): ChildProcess => {
        spawnedArgs = args;
        const script = `
          const buf = Buffer.alloc(960 * 2 * 4);
          for (let i = 0; i < 960; i++) {
            const s = Math.sin((2 * Math.PI * 440 * i) / 48000) * 0.5;
            buf.writeFloatLE(s, i * 8);
            buf.writeFloatLE(s, i * 8 + 4);
          }
          const iv = setInterval(() => {
            process.stdout.write(buf);
          }, 15);
          process.on('SIGTERM', () => { clearInterval(iv); process.exit(0); });
        `;
        return spawn(process.execPath, ['-e', script], opts);
      },
    });
    expect(capState.backend).toBe('pipewire');
    expect(capState.nodeName).toBe('bluez_input.AA_BB_CC_DD_EE_99.a2dp_sink');
    expect(spawnedArgs).toContain('--target=bluez_input.AA_BB_CC_DD_EE_99.a2dp_sink');

    for (
      let i = 0;
      i < 30 &&
      (receivedFrames.length < 3 || (bt.getReceiverOsCaptureState()?.framesCaptured ?? 0) < 960 * 4);
      i++
    ) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((bt.getReceiverOsCaptureState()?.framesCaptured ?? 0)).toBeGreaterThanOrEqual(960 * 4);
    expect(receivedFrames.length).toBeGreaterThanOrEqual(3);
    const peak = receivedFrames.flatMap((a) => [...a]).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeGreaterThan(0.2);

    await bt.stopReceiverOsCapture();
    expect(bt.getReceiverOsCaptureState()).toBeUndefined();
  });

  it('Adversarial #23 & #24: consumes real host driver timing probe into HubRouteSyncManager and rejects driver-reported route echo double-counting', async () => {
    const probed = await probeHostDriverTiming({
      deviceUid: 'com.haus.audio.device.default',
    });
    if (process.platform === 'darwin' && probed.totalReportedLatencyMs !== null) {
      // Expected mean occupancy adapts to active CoreAudio device sampleRate (44.1 kHz / 48 kHz / ...),
      // and must not blindly report full ring capacity.
      expect(probed.backend).toBe('coreaudio');
      const raw = probed.rawProbe;
      if (
        raw &&
        typeof raw.sampleRate === 'number' &&
        raw.sampleRate > 0 &&
        typeof raw.deviceLatencyFrames === 'number' &&
        typeof raw.streamLatencyFrames === 'number' &&
        typeof raw.safetyOffsetFrames === 'number' &&
        typeof raw.bufferFrames === 'number' &&
        typeof raw.totalReportedLatencyMs === 'number'
      ) {
        const expectedMeanMs =
          ((raw.deviceLatencyFrames +
            raw.streamLatencyFrames +
            raw.safetyOffsetFrames +
            0.5 * raw.bufferFrames) *
            1000) /
          raw.sampleRate;
        expect(probed.totalReportedLatencyMs).toBeCloseTo(expectedMeanMs, 1);
        expect(probed.totalReportedLatencyMs).toBeLessThan(raw.totalReportedLatencyMs);
      } else {
        expect(probed.totalReportedLatencyMs).toBeGreaterThan(0);
      }
    }

    const now = Date.now();
    const dev: PhysicalMediaDevice = {
      id: 'dev-phys-1',
      homeId: 'home-default',
      name: 'Local DAC',
      category: 'speaker',
      scope: 'home-existing',
      entityIds: [],
      evidence: [],
      conflicts: [],
      available: true,
      supportsSpeaker: true,
      supportsMicrophone: false,
      supportsVideo: false,
      preferredProtocol: 'physical',
      endpoints: [
        {
          endpointId: 'dev-phys-1:phys',
          physicalDeviceId: 'dev-phys-1',
          protocol: 'physical',
          displayName: 'Local DAC',
          scope: 'home-existing',
          addresses: ['127.0.0.1'],
          port: 0,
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
    const mgr = new HubRouteSyncManager({
      routeId: 'driver-probe-check',
      coordinatorHubId: 'hub-local',
      targets: [dev],
    });
    mgr.handleSinkTimingFeedback({
      kind: 'transport-latency',
      deviceId: 'dev-phys-1',
      protocol: 'physical',
      latencyMs: probed.totalReportedLatencyMs ?? 8.0,
      uncertaintyMs: 2.0,
      component: 'os-audio-stack',
      provenance: 'reported',
      source: 'driver-timing-probe:coreaudio',
      observedAtMs: Date.now(),
    });
    expect(mgr.getFeedbackStats().driverObservationsConsumed).toBe(1);
    const beforeEcho = mgr.snapshot().endpoints[0]!.effectiveLatencyMs!;

    // Adversarial #24: driver-reported downstream route echo MUST NOT be stacked onto route latency!
    mgr.recordLatencyObservation({
      id: 'echo-1',
      endpointId: 'dev-phys-1:phys',
      component: 'virtual-driver-buffer',
      valueMs: 200,
      uncertaintyMs: 1.0,
      source: 'driver-reported-route-echo',
      provenance: 'reported',
      clockDomain: 'haus-monotonic',
      observedAtMs: Date.now(),
      validityMs: 10_000,
    });
    expect(mgr.snapshot().endpoints[0]!.effectiveLatencyMs).toBeCloseTo(beforeEcho, 2);
  });
});
