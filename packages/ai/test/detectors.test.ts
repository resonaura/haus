/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { test } from 'vitest';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Detectors,
  isVisionWorkerAvailable,
  type DetectorsCapacityPort,
  type VisionWorkerOptions,
} from '../src/index.js';
test('inference jobs obey quotas, isolate capabilities, bound event history and expire', async (t) => {
  let at = 1000,
    stopped = 0;
  const capacity: DetectorsCapacityPort = {
    pressured: false,
    detectors: 1,
    memory: 512,
    memoryUsed: 100,
  };
  const options: VisionWorkerOptions[] = [];
  const jobs = new Detectors('http://helper.test:8099', capacity, {
    now: () => at,
    worker: (input) => {
      options.push(input);
      return {
        state: 'running',
        lastFrame: at,
        lastResult: at,
        calibrated: true,
        stop: async () => {
          stopped++;
        },
      };
    },
  });
  jobs.supported = true;
  t.onTestFinished(() => jobs.stop());
  assert.throws(() => jobs.start('http://another.test/private'), /invalid_detector_source/);
  const source = `http://helper.test:8099/cluster/source/${'a'.repeat(48)}/${'b'.repeat(24)}.m3u8`;
  // The path alone is not enough: a foreign host with a well-formed path is refused too.
  assert.throws(
    () => jobs.start(source.replace('helper.test', 'another.test')),
    /invalid_detector_source/,
  );
  capacity.playbackBusy = true;
  assert.throws(() => jobs.start(source), /detector_busy/);
  capacity.playbackBusy = false;
  const { id } = jobs.start(source);
  assert.throws(() => jobs.start(source), /detector_busy/);
  const onDetection = options[0]?.onDetection;
  assert.ok(onDetection);
  for (let index = 0; index < 100; index++) onDetection({ kind: 'person', at });
  const job = jobs.jobs.get(id);
  assert.ok(job);
  assert.equal(job.events.length, 64);
  assert.equal(job.events.at(-1)?.sequence, 100);
  at += 46000;
  await jobs.prune();
  assert.equal(jobs.jobs.size, 0);
  assert.equal(stopped, 1);
  const again = jobs.start(source, 'objects');
  assert.equal(jobs.status().active, 1);
  await jobs.remove(again.id);
  assert.equal(jobs.status().active, 0);
  assert.equal(stopped, 2);
  capacity.pressured = true;
  assert.throws(() => jobs.start(source), /detector_busy/);
});
test('host pressure pauses new analysis and retires sustained overload without touching streams', async (t) => {
  let at = 100000,
    stopped = 0;
  const capacity: DetectorsCapacityPort = {
    detectors: 1,
    memory: 1024,
    memoryUsed: 100,
    pressured: false,
    analysisPressured: false,
  };
  const jobs = new Detectors('http://helper.test:8099', capacity, {
    now: () => at,
    worker: () => ({
      state: 'running',
      lastFrame: at,
      lastResult: at,
      calibrated: true,
      stop: async () => {
        stopped++;
      },
    }),
  });
  t.onTestFinished(() => jobs.stop());
  jobs.supported = true;
  const source = `http://helper.test:8099/cluster/source/${'a'.repeat(48)}/${'b'.repeat(24)}.m3u8`;
  jobs.start(source);
  capacity.analysisPressured = true;
  assert.equal(jobs.status().max, 0);
  await jobs.prune();
  at += 10000;
  await jobs.prune();
  assert.equal(stopped, 0);
  capacity.analysisPressured = false;
  await jobs.prune();
  capacity.analysisPressured = true;
  await jobs.prune();
  at += 21000;
  await jobs.prune();
  assert.equal(stopped, 1);
  assert.equal(jobs.jobs.size, 0);
  assert.equal(capacity.pressured, false);
});

test('initialize marks detectors supported when native vision binary is executable without model.onnx', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'haus-ai-bin-'));
  const binPath = join(dir, 'haus-vision-worker');
  const missingModel = join(dir, 'missing-model.onnx');
  await writeFile(binPath, '#!/bin/sh\nexit 0\n', 'utf8');
  await chmod(binPath, 0o755);
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));

  const capacity: DetectorsCapacityPort = {
    detectors: 1,
    memory: 1024,
    memoryUsed: 100,
    pressured: false,
  };
  const withBin = new Detectors('http://helper.test:8099', capacity, {
    binaryPath: binPath,
    modelPath: missingModel,
  });
  await withBin.initialize();
  t.onTestFinished(() => withBin.stop());
  assert.equal(withBin.supported, true);

  const withoutRuntime = new Detectors('http://helper.test:8099', capacity, {
    binaryPath: join(dir, 'missing-bin'),
    modelPath: missingModel,
  });
  await withoutRuntime.initialize();
  t.onTestFinished(() => withoutRuntime.stop());
  assert.equal(withoutRuntime.supported, false);

  assert.equal(
    await isVisionWorkerAvailable({ binaryPath: binPath, modelPath: missingModel }),
    true,
  );
  assert.equal(await isVisionWorkerAvailable({ binaryPath: '', modelPath: missingModel }), false);
});
