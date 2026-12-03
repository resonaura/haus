/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { MEDIA_API_PATHS } from '@haus/core/media';
import { startSystemAudioNativeUplink, type NativeUplinkTelemetry } from '@haus/media/system-audio';
import type { NativeDriverPcmDiagnostics } from '@haus/core/media';
import { bootIsolatedMediaHub, makeObservation } from './test-harness.js';

const durationMs = Number(process.env.HAUS_MEDIA_SOAK_MS ?? 2000);
if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs % 20) throw new Error('invalid_soak_duration');

it.runIf(process.platform === 'darwin')('sustains the real HAL callback, strict native consumer, encrypted uplink, Hub DSP and digital sink', async () => {
  const cleanups: Array<() => Promise<void>> = [];
  const dir = await mkdtemp(join(tmpdir(), 'haus-digital-soak-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const build = fileURLToPath(new URL(`../../../../.cache/media-audio/${process.platform}-${process.arch}/`, import.meta.url));
  const previous = process.env.HAUS_AUDIO_SHM_PATH;
  const ringPath = join(dir, 'driver-ring');
  process.env.HAUS_AUDIO_SHM_PATH = ringPath;
  const expectedFrames = durationMs * 48;
  const cpuStart = process.cpuUsage();
  const startedAt = performance.now();
  let telemetry: NativeUplinkTelemetry | undefined;
  let latestCapture: NativeDriverPcmDiagnostics | undefined;
  let maxRingOccupancyFrames = 0;
  let report: Record<string, unknown> = {};
  let passed = false;
  const errors: unknown[] = [];
  try {
    const { mediaService, baseUrl } = await bootIsolatedMediaHub(cleanups);
    mediaService.ingestDiscoveryObservation(makeObservation('soak', 'physical', '127.0.0.1', 0, 'Digital soak'));
    const device = mediaService.listReconciledDevices()[0];
    if (!device) throw new Error('missing_soak_device');
    const sink = join(dir, 'output.f32');
    mediaService.registerPhysicalLoopbackSink(device.id, sink);
    const res = await fetch(baseUrl + MEDIA_API_PATHS.routes, { method: 'POST', headers: {
      authorization: 'Bearer admin-tok', 'content-type': 'application/json',
    }, body: JSON.stringify({ sourceKind: 'client-system-audio', destinationDeviceIds: [device.id] }) });
    expect(res.status).toBe(201);
    const route: { routeId: string } = await res.json();
    const producer = spawn(join(build, 'haus-media-hal-source'), [
      join(build, 'HausAudio.driver/Contents/MacOS/HausAudio'), ringPath, String(expectedFrames),
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let producerReport = '';
    producer.stdout.on('data', (bytes: Buffer) => { producerReport += bytes.toString(); });
    const exited = new Promise<number | null>((done, reject) => {
      producer.once('error', reject); producer.once('exit', done);
    });
    cleanups.push(async () => { producer.kill(); await exited; });
    let sent = 0;
    const stop = startSystemAudioNativeUplink({ routeId: route.routeId,
      nativeOutputBinary: join(build, 'haus-media-output'),
      hubTarget: () => ({ url: baseUrl, token: 'admin-tok' }),
      onError: (error) => errors.push(error),
      onTelemetry: (event) => { telemetry = event; sent = event.sentChunks; },
      onDiagnostics: (event) => { latestCapture = event; maxRingOccupancyFrames = Math.max(maxRingOccupancyFrames, event.ringOccupancyFrames ?? 0); },
    });
    cleanups.push(async () => stop());
    const producerExitCode = await exited;
    // Settle bounded pipes even on a failed run; capture every stage before assertions.
    const settled = await Promise.allSettled([
      expect.poll(() => sent, { timeout: 4000 }).toBe(expectedFrames / 960),
      expect.poll(() => mediaService.getRouteExecutionHandle(route.routeId)?.deliveredSinkFrames[device.id], { timeout: 4000 }).toBe(expectedFrames),
    ]);
    const handle = mediaService.getRouteExecutionHandle(route.routeId);
    const deliveredFrames = handle?.deliveredSinkFrames[device.id];
    const sync = handle?.getSyncFeedbackStats();
    stop();
    await mediaService.stopRoute(route.routeId);
    const source: unknown = producerReport.trim() ? JSON.parse(producerReport) : null;
    let frames = 0, wrongMarkers = 0, startupOvershoots = 0;
    const gain = 10 ** (-37.5 / 20);
    for await (const chunk of createReadStream(sink)) {
      if (!Buffer.isBuffer(chunk) || chunk.length % 8) throw new Error('misaligned_soak_output');
      for (let offset = 0; offset < chunk.length; offset += 8) {
        const expected = (frames % 4096) / 8192 * gain;
        const actual = chunk.readFloatLE(offset + 4);
        // The first 0.5 s includes the separately tested smooth startup envelope.
        // It must remain finite and below safe gain; settled samples must match exactly.
        if (frames < 24000) {
          if (!Number.isFinite(actual) || actual < 0 || actual > expected + 1e-7) startupOvershoots++;
        } else if (Math.abs(actual - expected) > 1e-7 || !Number.isFinite(actual)) wrongMarkers++;
        frames++;
      }
    }
    report = { sourceKind: 'actual-HAL-WriteMix-in-isolated-host', installedDriver: false,
      durationMs, expectedFrames, deliveredFrames, renderedFrames: frames, wrongMarkers,
      startupOvershoots, source, producerExitCode, telemetry, latestCapture,
      maxRingOccupancyFrames, sync,
      settlingFailures: settled.flatMap((result) => result.status === 'rejected' ? [String(result.reason)] : []),
      unmeasured: ['physical acoustic latency', 'latency percentiles', 'physical sync', 'dip-fade frequency'],
    };
    expect(producerExitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(telemetry).toMatchObject({ capturedFrames: expectedFrames, sentChunks: expectedFrames / 960,
      droppedChunks: 0, droppedFrames: 0, captureMissingFrames: 0 });
    expect(source).toMatchObject({ producedFrames: expectedFrames, writtenFrames: expectedFrames,
      consumedFrames: expectedFrames, overruns: 0 });
    expect(deliveredFrames).toBe(expectedFrames);
    expect(frames).toBe(expectedFrames);
    expect(wrongMarkers).toBe(0);
    expect(startupOvershoots).toBe(0);
    passed = true;
  } finally {
    report = { ...report, verification: passed ? 'ISOLATED_RUNTIME_VERIFIED' : 'FAILED',
      elapsedMs: performance.now() - startedAt, telemetry, latestCapture,
      errors: errors.map(String), nodeCpuMicroseconds: process.cpuUsage(cpuStart),
      nodeMemoryBytes: process.memoryUsage() };
    if (process.env.HAUS_MEDIA_SOAK_REPORT) await writeFile(process.env.HAUS_MEDIA_SOAK_REPORT, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    while (cleanups.length) await cleanups.pop()?.();
    if (previous === undefined) delete process.env.HAUS_AUDIO_SHM_PATH;
    else process.env.HAUS_AUDIO_SHM_PATH = previous;
  }
}, durationMs + 60_000);
