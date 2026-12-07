/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { ChildProcess, spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import {
  extractPersonEmbedding,
  probeVisionCapabilities,
  resolveVisionTiming,
  VisionWorker,
  type DetectionEvent,
} from '../src/index.js';

function processFixture() {
  const child = Object.assign(new ChildProcess(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const kill = vi.spyOn(child, 'kill').mockImplementation(() => {
    queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
    return true;
  });
  return { child, kill };
}

it('keeps one inference frame in flight, drops stale frames and waits for calibrated results', async () => {
  const children: ReturnType<typeof processFixture>[] = [];
  const frames: Buffer[] = [],
    detections: DetectionEvent[] = [];
  const processPort = { spawn };
  vi.spyOn(processPort, 'spawn').mockImplementation(() => {
    const fixture = processFixture();
    children.push(fixture);
    return fixture.child;
  });
  const worker = new VisionWorker({
    source: 'http://fixture.test/index.m3u8',
    interval: 0,
    onDetection: (event) => detections.push(event),
    spawnProcess: processPort.spawn,
  });
  const inference = children[0].child,
    decoder = children[1].child;
  try {
    inference.stdin.on('data', (frame: Buffer) => frames.push(frame));
    inference.stdout.write('{"type":"ready"}\n');
    for (let index = 0; index < 100; index++)
      decoder.stdout.emit('data', Buffer.alloc(320 * 180 * 3, index));
    expect(frames).toHaveLength(1);
    expect(frames[0][0]).toBe(0);
    expect(frames[0].at(-1)).toBe(0);
    inference.stdout.write(
      '{"type":"frame","calibrated":false,"processingMs":0,"detections":[{"kind":"person"}]}\n',
    );
    decoder.stdout.emit('data', Buffer.alloc(320 * 180 * 3, 123));
    expect(frames).toHaveLength(2);
    expect(frames[1][0]).toBe(123);
    expect(detections).toHaveLength(0);
    expect(worker.calibrated).toBe(false);
    inference.stdout.write(
      '{"type":"frame","calibrated":true,"processingMs":0,"detections":[{"kind":"person"}]}\n',
    );
    expect(detections).toHaveLength(1);
    expect(worker.calibrated).toBe(true);
    expect(worker.state).toBe('running');
  } finally {
    await worker.stop();
  }
  for (const fixture of children) expect(fixture.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
});

it('parses rich detections (packages, animals, vehicles, specific people, boxes, frameIndex, trackId) and capabilities', async () => {
  const children: ReturnType<typeof processFixture>[] = [];
  const detections: DetectionEvent[] = [];
  const processPort = { spawn };
  vi.spyOn(processPort, 'spawn').mockImplementation(() => {
    const fixture = processFixture();
    children.push(fixture);
    return fixture.child;
  });
  const worker = new VisionWorker({
    source: 'http://fixture.test/index.m3u8',
    interval: 0,
    targets: ['person', 'pet', 'vehicle', 'package'],
    recognizePeople: true,
    performanceProfile: 'eco',
    onDetection: (event) => detections.push(event),
    spawnProcess: processPort.spawn,
  });
  const inference = children[0]!.child;
  const decoder = children[1]!.child;
  try {
    inference.stdout.write(
      '{"type":"ready","capabilities":{"ortAvailable":true,"objectModelLoaded":true,"faceDetectLoaded":true,"faceRecLoaded":true,"objectBackend":"onnx-nanodet","personBackend":"onnx-sface"}}\n',
    );
    expect(worker.capabilities).toMatchObject({
      ortAvailable: true,
      objectModelLoaded: true,
      objectBackend: 'onnx-nanodet',
      personBackend: 'onnx-sface',
    });
    decoder.stdout.emit('data', Buffer.alloc(320 * 180 * 3, 7));
    inference.stdout.write(
      JSON.stringify({
        type: 'frame',
        frameIndex: 19,
        frameWidth: 320,
        frameHeight: 180,
        calibrated: true,
        processingMs: 12,
        detections: [
          {
            kind: 'person',
            label: 'person',
            confidence: 0.91,
            trackId: 4,
            frameIndex: 19,
            box: [96, 18, 160, 162],
            normalizedBox: [0.3, 0.1, 0.5, 0.9],
            personId: '11111111-1111-1111-1111-111111111111',
            personName: 'Анна',
            personScore: 0.64,
          },
          {
            kind: 'package',
            label: 'parcel',
            confidence: 0.76,
            trackId: 5,
            frameIndex: 19,
            box: [200, 120, 240, 160],
            normalizedBox: [0.625, 0.6667, 0.75, 0.8889],
            stationaryFrames: 4,
          },
        ],
      }) + '\n',
    );
    expect(detections).toHaveLength(2);
    expect(detections[0]).toMatchObject({
      kind: 'person',
      label: 'person',
      confidence: 0.91,
      trackId: 4,
      frameIndex: 19,
      frameWidth: 320,
      frameHeight: 180,
      box: [96, 18, 160, 162],
      normalizedBox: [0.3, 0.1, 0.5, 0.9],
      personId: '11111111-1111-1111-1111-111111111111',
      personName: 'Анна',
      personScore: 0.64,
    });
    expect(detections[1]).toMatchObject({
      kind: 'package',
      label: 'parcel',
      trackId: 5,
      stationaryFrames: 4,
    });
    expect(resolveVisionTiming('eco').threads).toBe(1);
    expect(resolveVisionTiming('eco').intervalMs).toBe(2500);
  } finally {
    await worker.stop();
  }
});

it('extracts deterministic person appearance embeddings and probes capabilities via compiled native binary', async () => {
  const binaryPath = fileURLToPath(new URL('../dist/bin/haus-vision-worker', import.meta.url));
  const caps = await probeVisionCapabilities({ binaryPath });
  expect(typeof caps.ortAvailable).toBe('boolean');
  expect(typeof caps.objectBackend).toBe('string');

  const frame = Buffer.alloc(320 * 180 * 3, 40);
  for (let y = 30; y < 140; y++) {
    for (let x = 100; x < 160; x++) {
      const idx = (y * 320 + x) * 3;
      frame[idx] = 30;
      frame[idx + 1] = 80;
      frame[idx + 2] = 210;
    }
  }
  const extracted = await extractPersonEmbedding({
    bgrFrame: frame,
    width: 320,
    height: 180,
    box: [100, 30, 160, 140],
    binaryPath,
  });
  expect(extracted.model).toBe('appearance-v1');
  expect(extracted.dimensions).toBe(64);
  expect(extracted.embedding).toHaveLength(64);
});
