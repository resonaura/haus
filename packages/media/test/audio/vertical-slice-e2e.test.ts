/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Readable, Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { MediaGraph } from '@haus/core/media';
import { MediaGraphEngine } from '../../src/graph/index.js';

function resolveNativeBinaries(): { outputBin: string; producerBin: string } {
  const fromEnv = process.env.HAUS_AUDIO_OUTPUT_BIN;
  const outputBin =
    fromEnv && existsSync(fromEnv)
      ? fromEnv
      : fileURLToPath(
          new URL(
            `../../../../.cache/media-audio/${process.platform}-${process.arch}/haus-media-output`,
            import.meta.url,
          ),
        );
  const producerBin = join(dirname(outputBin), 'haus-media-hal-ipc-producer');
  return { outputBin, producerBin };
}

function encodePacket(ptsSec: number, samples: Float32Array): Buffer {
  const payloadLen = 8 + samples.length * 4;
  const buf = Buffer.allocUnsafe(4 + payloadLen);
  buf.writeUInt32LE(payloadLen, 0);
  buf.writeDoubleLE(ptsSec, 4);
  for (let i = 0; i < samples.length; i++) {
    buf.writeFloatLE(samples[i] ?? 0, 12 + i * 4);
  }
  return buf;
}

describe('End-to-end native vertical audio slice (HAL SHM -> Capture -> Graph DSP -> Loopback Output)', () => {
  let workDir: string | undefined;

  afterEach(async () => {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
      workDir = undefined;
    }
  });

  it('transfers multichannel audio across 3 OS processes without touching physical audio hardware', async () => {
    const { outputBin, producerBin } = resolveNativeBinaries();
    expect(existsSync(outputBin)).toBe(true);
    expect(existsSync(producerBin)).toBe(true);

    workDir = await mkdtemp(join(tmpdir(), 'haus-vertical-audio-'));
    const shmPath = join(workDir, 'ring.shm');
    const loopbackOutPath = join(workDir, 'rendered.f32');

    const playbackProc = spawn(
      outputBin,
      ['--loopback-sink', loopbackOutPath, '--channels', '2', '--sample-rate', '48000'],
      { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], shell: false },
    );

    const playbackFd3 = playbackProc.stdio[3] as Writable;
    const playbackStdin = playbackProc.stdin as Writable;

    // Wait for playback ready event BEFORE starting capture/producer
    await new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error('playback ready timeout')), 5000);
      let acc = '';
      playbackProc.stdout?.on('data', (chunk: Buffer) => {
        acc += chunk.toString('utf8');
        if (acc.includes('"type":"ready"')) {
          clearTimeout(timer);
          resolveReady();
        }
      });
    });

    const volCmd = Buffer.allocUnsafe(5);
    volCmd[0] = 1;
    volCmd.writeFloatLE(1.0, 1);
    const startCmd = Buffer.allocUnsafe(9);
    startCmd[0] = 2;
    startCmd.writeDoubleLE(0.0, 1);
    playbackStdin.write(volCmd);
    let playbackStarted = false;

    const producer = spawn(producerBin, [shmPath, '48000', '6', '4800'], {
      stdio: ['ignore', 'ignore', 'pipe'],
      shell: false,
    });
    const captureProc = spawn(
      outputBin,
      [
        '--capture-shm',
        shmPath,
        '--capture-out-fd',
        '4',
        '--channels',
        '6',
        '--sample-rate',
        '48000',
        '--max-frames',
        '4800',
      ],
      { stdio: ['pipe', 'pipe', 'pipe', 'ignore', 'pipe'], shell: false },
    );
    const captureFd4 = captureProc.stdio[4] as Readable;

    const graph: MediaGraph = {
      id: 'vertical-slice-graph',
      sessionId: 'vertical-slice-session',
      revision: 1,
      nodes: [
        {
          id: 'src',
          kind: 'source',
          label: 'HAL 5.1 Capture',
          executionNodeId: 'local-host',
          format: {
            codec: 'pcm-f32le',
            sampleRate: 48000,
            channels: 6,
            layout: '5.1',
            sampleFormat: 'f32le',
          },
          dsp: {
            delayMs: 0,
            gainDb: 0,
            balance: 0,
            limiterCeilingDb: -0.3,
            eqBands: [
              {
                id: 'presence',
                enabled: true,
                frequencyHz: 440,
                gainDb: 2.0,
                q: 1.0,
                type: 'peaking',
              },
            ],
          },
        },
        {
          id: 'mix',
          kind: 'channel-mapper',
          label: 'Downmix 5.1 -> 2.0',
          executionNodeId: 'local-host',
          format: {
            codec: 'pcm-f32le',
            sampleRate: 48000,
            channels: 2,
            layout: '2.0',
            sampleFormat: 'f32le',
          },
          channelMatrix: [
            { inputChannel: 0, outputChannel: 0, gainLinear: 0.7 },
            { inputChannel: 2, outputChannel: 0, gainLinear: 0.5 },
            { inputChannel: 4, outputChannel: 0, gainLinear: 0.35 },
            { inputChannel: 1, outputChannel: 1, gainLinear: 0.7 },
            { inputChannel: 2, outputChannel: 1, gainLinear: 0.5 },
            { inputChannel: 5, outputChannel: 1, gainLinear: 0.35 },
          ],
        },
        {
          id: 'sink',
          kind: 'sink',
          label: 'Loopback Output',
          executionNodeId: 'local-host',
          format: {
            codec: 'pcm-f32le',
            sampleRate: 48000,
            channels: 2,
            layout: '2.0',
            sampleFormat: 'f32le',
          },
        },
      ],
      edges: [
        { id: 'e-src-mix', fromNodeId: 'src', toNodeId: 'mix', transport: 'in-process' },
        { id: 'e-mix-sink', fromNodeId: 'mix', toNodeId: 'sink', transport: 'in-process' },
      ],
    };
    const engine = new MediaGraphEngine(graph);

    let captureRxBuf = Buffer.alloc(0);
    let capturedFrames = 0;
    let renderedFrames = 0;
    const expectedChunks: Float32Array[] = [];

    await new Promise<void>((resolveCapture, rejectCapture) => {
      const timeout = setTimeout(() => rejectCapture(new Error('capture timeout')), 8000);
      captureFd4.on('data', (chunk: Buffer) => {
        captureRxBuf = Buffer.concat([captureRxBuf, chunk]);
        while (captureRxBuf.length >= 4) {
          const pktLen = captureRxBuf.readUInt32LE(0);
          if (captureRxBuf.length < 4 + pktLen) break;
          const pkt = captureRxBuf.subarray(4, 4 + pktLen);
          captureRxBuf = captureRxBuf.subarray(4 + pktLen);
          const ptsSec = pkt.readDoubleLE(0);
          const floatCount = (pktLen - 8) / 4;
          const frames = floatCount / 6;
          const block = new Float32Array(floatCount);
          for (let i = 0; i < floatCount; i++) {
            block[i] = pkt.readFloatLE(8 + i * 4);
          }
          capturedFrames += frames;
          engine.processQuantum(
            new Map([['src', block]]),
            Math.round(ptsSec * 1_000_000),
            (_node, outBuf, outFrames) => {
              const safeSlice = new Float32Array(outBuf.subarray(0, outFrames * 2));
              expectedChunks.push(safeSlice);
              const outPkt = encodePacket(renderedFrames / 48000, safeSlice);
              playbackFd3.write(outPkt);
              renderedFrames += outFrames;
              if (!playbackStarted) {
                playbackStarted = true;
                playbackStdin.write(startCmd);
              }
            },
          );
        }
      });
      captureFd4.on('end', () => {
        clearTimeout(timeout);
        resolveCapture();
      });
      captureFd4.on('error', rejectCapture);
    });

    // Wait for playback to report exact lossless drain after closing fd3
    let endedTelemetry: { renderedFrames?: number; droppedStale?: number; underruns?: number } = {};
    await new Promise<void>((resolveEnded, rejectEnded) => {
      const timer = setTimeout(() => rejectEnded(new Error('playback ended timeout')), 8000);
      let acc = '';
      playbackProc.stdout?.on('data', (chunk: Buffer) => {
        acc += chunk.toString('utf8');
        for (;;) {
          const nl = acc.indexOf('\n');
          if (nl < 0) break;
          const line = acc.slice(0, nl).trim();
          acc = acc.slice(nl + 1);
          if (line.includes('"type":"ended"')) {
            endedTelemetry = JSON.parse(line) as typeof endedTelemetry;
            clearTimeout(timer);
            resolveEnded();
          }
        }
      });
      playbackFd3.end();
    });

    playbackStdin.end();
    await new Promise<void>((resolveExit) => {
      if (playbackProc.exitCode !== null) resolveExit();
      else playbackProc.once('exit', () => resolveExit());
    });
    if (!producer.killed) producer.kill('SIGTERM');
    if (!captureProc.killed) captureProc.kill('SIGTERM');

    const rawRendered = await readFile(loopbackOutPath);
    const renderedSamples = new Float32Array(
      rawRendered.buffer,
      rawRendered.byteOffset,
      Math.floor(rawRendered.byteLength / 4),
    );
    const expectedAll = new Float32Array(4800 * 2);
    let expOffset = 0;
    for (const c of expectedChunks) {
      expectedAll.set(c, expOffset);
      expOffset += c.length;
    }

    let maxAbsError = 0;
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < renderedSamples.length; i++) {
      const v = renderedSamples[i] ?? 0;
      const e = expectedAll[i] ?? 0;
      maxAbsError = Math.max(maxAbsError, Math.abs(v - e));
      sumSq += v * v;
      peak = Math.max(peak, Math.abs(v));
    }
    const rms = Math.sqrt(sumSq / Math.max(1, renderedSamples.length));

    expect(capturedFrames).toBe(4800);
    expect(renderedFrames).toBe(4800);
    expect(endedTelemetry.renderedFrames).toBe(4800);
    expect(endedTelemetry.droppedStale).toBe(0);
    expect(renderedSamples.length / 2).toBe(4800);
    expect(maxAbsError).toBeLessThan(1e-5);
    expect(rms).toBeGreaterThan(0.05);
    expect(peak).toBeLessThanOrEqual(1.0);
  });
});
