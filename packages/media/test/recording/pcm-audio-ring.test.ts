/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { test } from 'vitest';
import { CameraRing, cameraMetadata, cameraProcess, MediaRuntime } from '@haus/media';
import { defaultMediaRuntime } from '../../src/pipeline/tools.js';
import { spawnRecordingCapture } from '../../src/recording/capture.js';

test('spawnRecordingCapture enables +genpts+discardcorrupt for RTSP streams', () => {
  let argsObserved: readonly string[] = [];
  const spawnProcess = ((_file: string, args: readonly string[], _opts: SpawnOptions) => {
    argsObserved = args;
    return new EventEmitter() as unknown as ChildProcess;
  }) as typeof import('node:child_process').spawn;

  spawnRecordingCapture({
    source: 'rtsp://192.168.1.20/live',
    recordAudio: true,
    segmentList: '/tmp/index.csv',
    segmentPattern: '/tmp/seg-%09d.mp4',
    runtime: new MediaRuntime({ spawnProcess }),
  });

  const fflagsIdx = argsObserved.indexOf('-fflags');
  assert.ok(fflagsIdx >= 0);
  assert.equal(argsObserved[fflagsIdx + 1], '+genpts+discardcorrupt');
});

test(
  'CameraRing transcodes G.711 pcm_alaw audio while stream-copying H.264 video and finalizes playable MP4 clips',
  { timeout: 25_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'haus-ring-pcm-'));
    t.onTestFinished(async () => {
      await rm(root, { recursive: true, force: true });
    });

    // Generate a synthetic camera source file carrying H.264 + pcm_alaw (like Aqara/Eufy/Tuya RTSP)
    const sourceMkv = join(root, 'camera-pcm-source.nut');
    await cameraProcess('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=8000',
      '-t',
      '6',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '15',
      '-c:a',
      'pcm_alaw',
      sourceMkv,
    ]);

    // Override startReader input to read local NUT fixture without -rtsp_transport tcp
    let readerArgs: string[] = [];
    const realSpawn = defaultMediaRuntime.spawnProcess;
    const customRuntime = new MediaRuntime({
      tools: defaultMediaRuntime.tools,
      spawnProcess: ((file: string, args: readonly string[], options: SpawnOptions) => {
        const filtered = [...args];
        const rtspIdx = filtered.indexOf('-rtsp_transport');
        if (rtspIdx >= 0) filtered.splice(rtspIdx, 2);
        const timeoutIdx = filtered.indexOf('-timeout');
        if (timeoutIdx >= 0) filtered.splice(timeoutIdx, 2);
        readerArgs = filtered;
        return realSpawn(file, filtered, options);
      }) as typeof import('node:child_process').spawn,
    });

    let finishedPath = '';
    const ring = new CameraRing(root, sourceMkv, {
      runtime: customRuntime,
      requireAudio: true,
      recordAudio: true,
      onRecordingReady: async (job) => {
        finishedPath = job.output ?? '';
      },
    });
    t.onTestFinished(async () => {
      await ring.stop();
    });

    await ring.start();

    assert.equal(readerArgs.includes('copy'), true);
    assert.equal(readerArgs.includes('aac'), true);

    const deadline = Date.now() + 10_000;
    while (!ring.ready() && Date.now() < deadline) {
      await pause(150);
      await ring.sample();
    }
    assert.equal(ring.ready(), true, 'CameraRing must become ready with AAC audio from pcm_alaw');
    assert.equal(ring.metadata?.audio, true);
    assert.equal(ring.metadata?.video, true);

    const firstSeg = ring.segments[0];
    const lastSeg = ring.segments.at(-1);
    assert.ok(firstSeg && lastSeg);

    const eventId = randomUUID();
    await ring.record({
      eventId,
      startAt: Math.round(firstSeg.startAt),
      endAt: Math.round(Math.min(lastSeg.endAt, firstSeg.startAt + 3500)),
      metadata: {
        id: eventId,
        cameraId: 'camera.porch',
        startAt: Math.round(firstSeg.startAt),
        endAt: Math.round(Math.min(lastSeg.endAt, firstSeg.startAt + 3500)),
        kinds: ['manual'],
      },
    });

    const job = ring.jobs.get(eventId);
    assert.ok(job);

    // Advance ring clock past post-roll tail check so finalizeRecording triggers
    const targetNow = job.endAt + 3500;
    ring.now = () => targetNow;
    ring.metadataAt = targetNow;
    ring.freshAt = targetNow;
    await ring.sample();
    await ring.finalizing;

    assert.equal(job.state, 'ready');
    assert.ok(finishedPath.length > 0);
    assert.ok((await stat(finishedPath)).size > 0);
    const mp4Meta = await cameraMetadata(finishedPath);
    assert.equal(mp4Meta.video, true);
    assert.equal(mp4Meta.audio, true);
  },
);
