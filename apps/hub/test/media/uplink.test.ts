/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import { MEDIA_API_PATHS } from '@haus/core/media';
import { startSystemAudioNativeUplink } from '@haus/media/system-audio';
import { bootIsolatedMediaHub, makeObservation } from './test-harness.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.(); });

it('streams PCM through one encrypted native upgrade, actual Hub DSP and digital output without per-block HTTP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'haus-native-uplink-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const { app, mediaService, baseUrl } = await bootIsolatedMediaHub(cleanups);
  mediaService.ingestDiscoveryObservation(makeObservation('local', 'physical', '127.0.0.1', 0, 'Digital sink'));
  const device = mediaService.listReconciledDevices()[0];
  if (!device) throw new Error('missing_fixture_sink');
  const sinkPath = join(dir, 'out.f32');
  mediaService.registerPhysicalLoopbackSink(device.id, sinkPath);
  const response = await fetch(baseUrl + MEDIA_API_PATHS.routes, { method: 'POST', headers: {
    authorization: 'Bearer admin-tok', 'content-type': 'application/json',
  }, body: JSON.stringify({ sourceKind: 'client-system-audio', destinationDeviceIds: [device.id] }) });
  expect(response.status).toBe(201);
  const route: { routeId: string } = await response.json();
  let requests = 0;
  let upgrades = 0;
  app.getHttpServer().on('request', () => { requests++; });
  app.getHttpServer().on('upgrade', () => { upgrades++; });
  const errors: unknown[] = [];
  let sent = 0;
  let dropped = 0;
  const pcm = new PassThrough();
  const stop = startSystemAudioNativeUplink({ routeId: route.routeId, pcmStream: pcm,
    hubTarget: () => ({ url: baseUrl, token: 'admin-tok' }),
    onError: (e) => errors.push(e), onTelemetry: (t) => { sent = t.sentChunks; dropped = t.droppedChunks; } });
  cleanups.push(async () => stop());
  const block = Buffer.alloc(960 * 2 * 4);
  for (let i = 0; i < block.length; i += 4) block.writeFloatLE(0.5, i);
  for (let i = 0; i < 25; i++) {
    pcm.write(block);
    await new Promise((done) => setTimeout(done, 20));
  }
  await expect.poll(() => sent, { timeout: 2000 }).toBe(25);
  await expect.poll(() => mediaService.getRouteExecutionHandle(route.routeId)?.deliveredSinkFrames[device.id], { timeout: 2000 }).toBe(25 * 960);
  expect(errors).toEqual([]);
  expect(dropped).toBe(0);
  expect(requests).toBe(1); // One protected credential admission; no per-block POSTs.
  expect(upgrades).toBe(1);
  await mediaService.setRouteMute(route.routeId, { homeId: 'home-alpha', userId: 'api-admin', role: 'admin', grantedScopes: [] }, true);
  for (let i = 0; i < 10; i++) { pcm.write(block); await new Promise((done) => setTimeout(done, 20)); }
  await new Promise((done) => setTimeout(done, 150));
  stop();
  await mediaService.stopRoute(route.routeId);
  const bytes = await readFile(sinkPath);
  expect(bytes.byteLength).toBe(35 * 960 * 2 * 4);
  let peak = 0;
  for (let i = 0; i < 25 * 960 * 8; i += 4) peak = Math.max(peak, Math.abs(bytes.readFloatLE(i)));
  expect(peak).toBeLessThanOrEqual(0.5 * 10 ** (-37.5 / 20) + 1e-6);
  expect(peak).toBeGreaterThan(0.006);
  for (let i = 30 * 960 * 8; i < bytes.length; i += 4) expect(bytes.readFloatLE(i)).toBe(0);
}, 10_000);

it('preserves coalesced pipe batches while the encrypted socket is writable', async () => {
  const { app, mediaService, baseUrl } = await bootIsolatedMediaHub(cleanups);
  mediaService.ingestDiscoveryObservation(makeObservation('burst', 'physical', '127.0.0.1', 0, 'Coalesced digital sink'));
  const device = mediaService.listReconciledDevices()[0];
  if (!device) throw new Error('missing_fixture_sink');
  const dir = await mkdtemp(join(tmpdir(), 'haus-coalesced-uplink-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const sink = join(dir, 'out.f32');
  mediaService.registerPhysicalLoopbackSink(device.id, sink);
  const response = await fetch(baseUrl + MEDIA_API_PATHS.routes, { method: 'POST', headers: {
    authorization: 'Bearer admin-tok', 'content-type': 'application/json',
  }, body: JSON.stringify({ sourceKind: 'client-system-audio', destinationDeviceIds: [device.id] }) });
  expect(response.status).toBe(201);
  const route: { routeId: string } = await response.json();
  let upgraded = false;
  app.getHttpServer().on('upgrade', () => { upgraded = true; });
  const stream = new PassThrough();
  const errors: unknown[] = [];
  let sent = 0, dropped = 0;
  const stop = startSystemAudioNativeUplink({ routeId: route.routeId, pcmStream: stream,
    hubTarget: () => ({ url: baseUrl, token: 'admin-tok' }),
    onError: (error) => errors.push(error),
    onTelemetry: (event) => { sent = event.sentChunks; dropped = event.droppedChunks; },
  });
  cleanups.push(async () => stop());
  await expect.poll(() => upgraded).toBe(true);
  // A 46 KB pipe read contains six 20 ms batches. It fits the socket's writable
  // buffer, so Promise scheduling must not consume the three-batch stall budget.
  stream.write(Buffer.alloc(6 * 960 * 8));
  await expect.poll(() => sent, { timeout: 2000 }).toBe(6);
  await expect.poll(() => mediaService.getRouteExecutionHandle(route.routeId)?.deliveredSinkFrames[device.id], { timeout: 2000 }).toBe(6 * 960);
  expect(errors).toEqual([]);
  expect(dropped).toBe(0);
  stop();
  await mediaService.stopRoute(route.routeId);
  expect((await readFile(sink)).byteLength).toBe(6 * 960 * 8);
}, 10_000);
