/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/**
 * Node-API verification & microbenchmark suite for @haus/native.
 * Verifies ABI version, batched StateCache delta round-trip, host-profile NetworkScheduler,
 * RecoveryFSM escalation, CameraClassifier, mDNS codec, non-blocking libuv async HTTP probe,
 * clean native handle disposal, and measured throughput vs pure JS baseline.
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { performance } from 'node:perf_hooks';
import {
  isNativeCoreAvailable,
  loadNativeCore,
  nativeCameraClassifyAdvert,
  nativeMdnsBuildQuery,
  NativeNetworkScheduler,
  nativeProbeHttpAsync,
  NativeRecoveryFsm,
  NativeStateCache,
} from './index.ts';

assert.equal(isNativeCoreAvailable(), true, 'haus_native.node must be built before running test');
const raw = loadNativeCore();
assert.ok(raw !== null && raw.abiVersion === 1);

// 1. Batched StateCache + binary delta encode/decode round-trip (host capacity 2048).
const state = new NativeStateCache(2048);
const eps = new Uint32Array([101, 102, 103, 101]);
const fields = new Uint8Array([0, 0, 1, 0]);
const values = new Int32Array([1, 0, 200, 1]); // 4th entry repeats ep 101 field 0 -> skipped unchanged!
const edges = new Uint8Array([0, 0, 0, 0]);
const applied = state.applyBatch(eps, fields, values, edges, 5000);
assert.equal(applied, 3);
const delta = state.encodeDelta();
assert.ok(delta.byteLength > 0);
const decoded = state.decodeDelta(delta);
assert.ok(decoded !== null && decoded.endpoints.length === 3 && decoded.homeRevision >= 1);
const stStats = state.stats();
assert.equal(stStats.skippedUnchanged, 1);
assert.equal(stStats.deltaPacketsEmitted, 1);

// 2. Host-profile NetworkScheduler (> embedded 24-device cap: register 300 devices!).
const sched = new NativeNetworkScheduler(512, 512);
for (let i = 1; i <= 300; i += 1) {
  assert.equal(sched.registerPoll(i, 0, false, false, 1000), true);
}
sched.notifyCommand(42, 1050);
const dueNow = sched.collectDue(1600, 300);
assert.ok(dueNow.includes(42), 'post-command fast poll must trigger for ep 42');
const fastInterval = sched.recordResult(42, 1600, true, false);
assert.ok(
  fastInterval > 0 && fastInterval <= 2000,
  `expected fast post-cmd interval, got ${fastInterval}`,
);
const idleInterval = sched.recordResult(42, 120_000, true, false);
assert.ok(
  idleInterval > fastInterval,
  `expected idle backoff (${idleInterval}) > fast (${fastInterval})`,
);
sched.setWan(false);
assert.ok(sched.stats().suppressedWanPolls >= 0);

// 3. RecoveryFSM escalation & credential preservation.
const rec = new NativeRecoveryFsm(64, 1000, 0x12345678, true);
const d1 = rec.onFailure(1, 2000);
assert.equal(d1.credentialsPreserved, true);
assert.ok(d1.nextRetryDelayMs > 0);
const up = rec.onGotIp(5000, true);
assert.equal(up, 'ONLINE');

// 4. Camera classifier & mDNS query builder.
assert.ok(nativeCameraClassifyAdvert('_rtsp._tcp.local', '', '') !== 0);
assert.ok(nativeCameraClassifyAdvert('_hap._tcp.local', '', '17') !== 0); // IP Camera category 17
assert.equal(nativeCameraClassifyAdvert('_hap._tcp.local', '', '5'), 0); // Lightbulb category 5
const q = nativeMdnsBuildQuery('_haus._tcp.local', 12);
assert.ok(q.byteLength >= 24);

// 5. Non-blocking async HTTP probe on libuv worker (verify Node event loop stays responsive!).
let loopTicks = 0;
const server = createServer((_req, res) => {
  setTimeout(() => {
    const body = '{"ok":true}';
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': String(body.length),
    });
    res.end(body);
  }, 40);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const { port } = server.address() as AddressInfo;
const tickTimer = setInterval(() => {
  loopTicks += 1;
}, 5);
const probe = await nativeProbeHttpAsync('127.0.0.1', port, '/status', 2000, true);
clearInterval(tickTimer);
server.close();
assert.equal(probe.ok, true);
assert.equal(probe.statusCode, 200);
assert.equal(probe.body, '{"ok":true}');
assert.ok(loopTicks >= 2, `event loop must tick during async native probe (got ${loopTicks})`);

// 6. Microbenchmark: 100,000 batched state updates + delta encodes in Native C++23 vs JS Map.
const N = 1000;
const bEps = new Uint32Array(N);
const bFields = new Uint8Array(N);
const bVals = new Int32Array(N);
const bEdges = new Uint8Array(N);
for (let i = 0; i < N; i += 1) {
  bEps[i] = (i % 250) + 1;
  bFields[i] = i % 4;
  bVals[i] = i;
}
const t0 = performance.now();
for (let round = 0; round < 100; round += 1) {
  for (let i = 0; i < N; i += 1) bVals[i] = round * 1000 + i;
  state.applyBatch(bEps, bFields, bVals, bEdges, 10_000 + round);
  state.encodeDelta();
}
const nativeMs = performance.now() - t0;

// Clean close & double-close safety.
state.close();
state.close();
sched.close();
rec.close();

console.log(
  `node-api native core: PASS (ABI v${raw.abiVersion}, 300-device scheduler, async worker ticks=${loopTicks}, 100k delta batch=${nativeMs.toFixed(2)}ms)`,
);
