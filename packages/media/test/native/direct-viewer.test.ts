/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { NativeCameraMedia } from '../../src/stream/native.js';
import { ProcessFixture, spawnFixture } from '../support/process.js';
import { required, record } from '../support/values.js';

class FakeChild extends ProcessFixture {
  constructor(write?: (text: string) => void) {
    super();
    this.stdin.on('data', (chunk: Buffer) => write?.(chunk.toString()));
  }
  override kill(): boolean {
    if (this.exitCode !== null) return false;
    return super.kill();
  }
}

const emit = (child: FakeChild, value: Record<string, unknown>) =>
  child.stdout.write(JSON.stringify(value) + '\n');

test('direct C++ WebRTC viewer skips spawning per-viewer FFmpeg on connect', async (t) => {
  const ffmpegSpawns: Array<{ file: string; args: string[]; child: FakeChild }> = [];
  const logs: Array<Record<string, unknown>> = [];
  let native: FakeChild | undefined;
  const engine = new NativeCameraMedia('/unused', {
    binary: 'haus-camera-media-test',
    log: (event, fields) => logs.push({ event, ...fields }),
    spawnProcess: spawnFixture((file, args) => {
      if (file === 'haus-camera-media-test') {
        native = new FakeChild((text) => {
          for (const line of text.trim().split('\n')) {
            const command = record(JSON.parse(line));
            if (command.cmd === 'start_relay')
              queueMicrotask(() =>
                emit(required(native), { event: 'relay_started', did: command.did }),
              );
            if (command.cmd === 'start_viewer')
              queueMicrotask(() =>
                emit(required(native), {
                  event: 'viewer_offer',
                  viewer_id: command.viewer_id,
                  did: command.did,
                  rtp_port: 0,
                  audio_rtp_port: 0,
                  direct_media: true,
                  sdp: 'v=0\r\na=candidate:1 1 udp 100 172.19.0.2 8555 typ host generation 0\r\n',
                }),
              );
            if (command.cmd === 'exit') queueMicrotask(() => required(native).kill());
          }
        });
        queueMicrotask(() => emit(required(native), { event: 'ready' }));
        return required(native);
      }
      const child = new FakeChild();
      child.stderr = new PassThrough();
      ffmpegSpawns.push({ file, args, child });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    }),
  });
  t.onTestFinished(() => engine.stop());

  await engine.initialize('192.168.1.8');
  const id = randomUUID();
  await engine.add(id, 'rtsp://user:secret@192.168.1.15:8554/live', {
    sourceKind: 'rtsp',
    cameraId: 'camera.yard',
  });
  emit(required(native), { event: 'relay_ready', did: id });

  const result = await engine.offer(
    id,
    'fixture-owner-123456789',
    'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n',
  );
  assert.equal(engine.viewers.get(result.viewerId)?.directMedia, true);

  emit(required(native), {
    event: 'viewer_state',
    viewer_id: result.viewerId,
    did: id,
    state: 'connected',
  });
  await new Promise((resolve) => setTimeout(resolve, 40));

  assert.equal(
    ffmpegSpawns.length,
    1,
    'only the warm source producer should run; direct C++ WebRTC must not spawn a per-viewer FFmpeg',
  );
  assert.ok(
    logs.some((entry) => entry.event === 'viewer_connected' && entry.directMedia === true),
    'viewer_connected diagnostic should record directMedia=true',
  );
  engine.closeViewer(result.viewerId, 'fixture-owner-123456789');
});
