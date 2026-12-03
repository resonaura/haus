/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { startSystemAudioNativeUplink } from '../../src/system-audio/native-uplink.js';

function encodeNativeCapturePacket(pcm: Buffer, ptsSec: number): Buffer {
  const pkt = Buffer.alloc(12 + pcm.byteLength);
  pkt.writeUInt32LE(8 + pcm.byteLength, 0);
  pkt.writeDoubleLE(ptsSec, 4);
  pcm.copy(pkt, 12);
  return pkt;
}

describe('startSystemAudioNativeUplink', () => {
  it('keeps explicit HTTP compatibility mode off the microphone path', async () => {
    const received: Array<{
      path?: string;
      auth?: string;
      contentType?: string;
      channels?: string;
      ptsUs?: string;
      eof?: string;
      body: Buffer;
    }> = [];

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({
          path: req.url,
          auth: req.headers.authorization,
          contentType: req.headers['content-type'],
          channels: String(req.headers['x-haus-channels'] ?? ''),
          ptsUs: String(req.headers['x-haus-pts-us'] ?? ''),
          eof: req.headers['x-haus-eof'] ? String(req.headers['x-haus-eof']) : undefined,
          body: Buffer.concat(chunks),
        });
        res.statusCode = 200;
        res.end('ok');
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('server_addr_unavailable');

    let capturedArgs: readonly string[] = [];
    const stdout = new PassThrough();
    const fd4 = new PassThrough();
    const stdin = new PassThrough();

    const fakeSpawn = ((_cmd: string, args: readonly string[]) => {
      capturedArgs = args;
      const proc = new EventEmitter() as EventEmitter & {
        stdin: PassThrough;
        stdout: PassThrough;
        stdio: [PassThrough, PassThrough, null, null, PassThrough];
        kill: () => boolean;
      };
      proc.stdin = stdin;
      proc.stdout = stdout;
      proc.stdio = [stdin, stdout, null, null, fd4];
      proc.kill = () => true;
      return proc as never;
    }) as unknown as NonNullable<Parameters<typeof startSystemAudioNativeUplink>[0]['spawnProc']>;

    const readyReasons: string[] = [];
    const errors: unknown[] = [];

    const stop = startSystemAudioNativeUplink({
      routeId: 'route-test-1',
      platform: 'darwin',
      driverUid: 'com.haus.audio.device.default',
      nativeOutputBinary: '/usr/local/bin/haus-media-output',
      sampleRate: 48_000,
      channels: 2,
      batchMs: 20,
      spawnProc: fakeSpawn,
      hubTarget: () => ({
        url: `http://127.0.0.1:${addr.port}`,
        token: 'tok-abc',
      }),
      transport: 'http-compatibility',
      onReady: (info) => readyReasons.push(info.reason),
      onError: (err) => errors.push(err),
    });

    expect(capturedArgs).toContain('--capture-driver');
    expect(capturedArgs).toContain('com.haus.audio.device.default');
    expect(capturedArgs).not.toContain('--capture-macos-hal');
    expect(capturedArgs).not.toContain('--allow-mic-fallback');

    stdout.write(
      '{"type":"ready","reason":"shm_capture","backend":"driver-ipc","sampleFormat":"float32le","sampleRate":48000,"channels":2}\n',
    );

    // Emit two 10ms chunks = one 20ms batch (960 frames * 8 bytes = 7680 bytes)
    const halfBatch = Buffer.alloc(480 * 8);
    for (let i = 0; i < 480 * 2; i++) halfBatch.writeFloatLE(0.25, i * 4);
    fd4.write(encodeNativeCapturePacket(halfBatch, 0.0));
    fd4.write(encodeNativeCapturePacket(halfBatch, 0.01));

    await new Promise((r) => setTimeout(r, 80));
    stop();
    await expect.poll(() => received.some((r) => r.eof === '1'), { timeout: 1000 }).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));

    expect(errors).toEqual([]);
    expect(readyReasons).toEqual(['shm_capture']);
    const dataReq = received.find((r) => !r.eof);
    expect(dataReq?.path).toBe('/api/media/routes/route-test-1/pcm');
    expect(dataReq?.auth).toBe('Bearer tok-abc');
    expect(dataReq?.contentType).toBe('application/octet-stream');
    expect(dataReq?.channels).toBe('2');
    expect(dataReq?.ptsUs).toBe('0');
    expect(dataReq?.body.byteLength).toBe(960 * 8);
    expect(dataReq?.body.readFloatLE(0)).toBeCloseTo(0.25, 5);
    expect(received.some((r) => r.eof === '1')).toBe(true);
  });

  it('backpressures the capture stream at its bounded queue and resumes without dropping batches', async () => {
    const pcmStream = new PassThrough();
    const sent: number[] = [];
    let droppedCount = 0;
    let maxQueued = 0;
    let releaseFirst!: () => void;
    let firstBlocked = true;

    const stop = startSystemAudioNativeUplink({
      routeId: 'route-bounded',
      pcmStream,
      batchMs: 20,
      maxQueuedBatches: 2,
      sendBinaryChunk: async ({ eof, pcm }) => {
        if (eof) return;
        sent.push(pcm.byteLength);
        if (firstBlocked) {
          firstBlocked = false;
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
      },
      onTelemetry: (t) => {
        droppedCount = t.droppedChunks;
        maxQueued = Math.max(maxQueued, t.maxQueuedBatchesObserved);
      },
    });

    // Write 6 batches worth of raw PCM (6 * 7680 bytes) while chunk 1 is blocked
    const chunk20ms = Buffer.alloc(960 * 8, 1);
    for (let i = 0; i < 6; i++) pcmStream.write(chunk20ms);

    await new Promise((r) => setTimeout(r, 20));
    releaseFirst();
    await expect.poll(() => sent.length, { timeout: 2000 }).toBe(6);
    stop();

    expect(droppedCount).toBe(0);
    expect(maxQueued).toBeLessThanOrEqual(2);
    expect(sent).toEqual(Array(6).fill(960 * 8));
  });
});
