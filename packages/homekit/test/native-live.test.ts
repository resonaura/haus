/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import type { ChildProcess, spawn } from 'node:child_process';
import { HomeKitMedia } from '../src/media.js';
import type { HomeKitNativeLiveStart, Prepare } from '../src/contracts.js';

function fakeProcess(): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  Object.assign(child, {
    stdout,
    stderr,
    stdin,
    exitCode: null,
    signalCode: null,
    killed: false,
    kill() {
      (child as { killed: boolean; exitCode: number | null }).killed = true;
      (child as { exitCode: number | null }).exitCode = 0;
      stdout.end();
      stderr.end();
      queueMicrotask(() => child.emit('close', 0, null));
      return true;
    },
  });
  queueMicrotask(() => child.emit('spawn'));
  return child;
}

const makePrepare = (sessionID: string, sessionId: string): Prepare => ({
  action: 'prepare',
  cameraId: 'camera.yard',
  owner: 'owner-native-homekit-test-1',
  sessionId,
  address: '192.168.1.50',
  request: {
    sessionID,
    targetAddress: '192.168.1.100',
    video: {
      port: 51000,
      srtpCryptoSuite: 0,
      key: randomBytes(16).toString('hex'),
      salt: randomBytes(14).toString('hex'),
    },
    audio: {
      port: 51002,
      srtpCryptoSuite: 0,
      key: randomBytes(16).toString('hex'),
      salt: randomBytes(14).toString('hex'),
    },
  },
});

const makeSpawnStub = (onSpawn: () => ChildProcess): typeof spawn =>
  ((..._args: Parameters<typeof spawn>) => onSpawn()) as typeof spawn;

test('HomeKitMedia uses native C++ SRTP engine for HD Opus 24kHz live streams without spawning FFmpeg', async (t) => {
  const starts: HomeKitNativeLiveStart[] = [];
  const stops: string[] = [];
  let spawns = 0;
  const media = new HomeKitMedia({
    input: async () => 'rtsp://127.0.0.1:49999/test',
    rtpPortRange: [19600, 19620],
    spawnProcess: makeSpawnStub(() => {
      spawns++;
      return fakeProcess();
    }),
    nativeLive: {
      start: async (options) => {
        starts.push(options);
        return true;
      },
      stop: (streamId) => {
        stops.push(streamId);
      },
    },
  });
  t.onTestFinished(() => media.stop());

  const sessionID = randomUUID();
  const sourceId = randomUUID();
  await media.prepare(makePrepare(sessionID, sourceId));

  const reply = await media.start({
    action: 'start',
    cameraId: 'camera.yard',
    owner: 'owner-native-homekit-test-1',
    sessionId: sourceId,
    address: '192.168.1.50',
    talkback: true,
    microphoneMuted: false,
    microphoneVolume: 100,
    request: {
      sessionID,
      video: {
        width: 1280,
        height: 720,
        fps: 30,
        max_bit_rate: 299,
        pt: 99,
        mtu: 1378,
        profile: 2,
        level: 2,
      },
      audio: {
        codec: 'OPUS',
        sample_rate: 24,
        pt: 110,
        max_bit_rate: 24,
        packet_time: 20,
      },
    },
  });

  assert.equal(reply.started, true);
  assert.equal(reply.native, true);
  assert.equal(spawns, 0, 'native C++ SRTP path must not spawn an FFmpeg process');
  assert.equal(starts.length, 1);
  assert.equal(starts[0]!.streamId, sessionID);
  assert.equal(starts[0]!.video.payloadType, 99);
  assert.equal(starts[0]!.audio.payloadType, 110);
  assert.ok(
    media.streams.get(sessionID)?.talk,
    'talkback must still be armed alongside native SRTP',
  );

  // Reconfiguring down to low-res (320x240) stops native SRTP and falls back to FFmpeg.
  const reconf = await media.start({
    action: 'start',
    cameraId: 'camera.yard',
    owner: 'owner-native-homekit-test-1',
    sessionId: sourceId,
    address: '192.168.1.50',
    microphoneMuted: false,
    microphoneVolume: 100,
    request: {
      sessionID,
      video: {
        width: 320,
        height: 240,
        fps: 15,
        max_bit_rate: 132,
        pt: 99,
        mtu: 1378,
        profile: 0,
        level: 0,
      },
      audio: {
        codec: 'OPUS',
        sample_rate: 24,
        pt: 110,
        max_bit_rate: 24,
        packet_time: 20,
      },
    },
  });
  assert.equal(reconf.native, false);
  assert.equal(stops.includes(sessionID), true);
  assert.equal(spawns, 1);

  media.stopStream(sessionID);
});

test('HomeKitMedia falls back cleanly to FFmpeg when nativeLive reports not ready', async (t) => {
  let spawns = 0;
  const media = new HomeKitMedia({
    input: async () => 'rtsp://127.0.0.1:49998/test',
    rtpPortRange: [19621, 19640],
    spawnProcess: makeSpawnStub(() => {
      spawns++;
      return fakeProcess();
    }),
    nativeLive: {
      start: async () => false,
      stop: () => {},
    },
  });
  t.onTestFinished(() => media.stop());

  const sessionID = randomUUID();
  const sourceId = randomUUID();
  await media.prepare(makePrepare(sessionID, sourceId));

  const reply = await media.start({
    action: 'start',
    cameraId: 'camera.yard',
    owner: 'owner-native-homekit-test-1',
    sessionId: sourceId,
    address: '192.168.1.50',
    microphoneMuted: false,
    microphoneVolume: 100,
    request: {
      sessionID,
      video: {
        width: 1920,
        height: 1080,
        fps: 30,
        max_bit_rate: 299,
        pt: 99,
        mtu: 1378,
        profile: 2,
        level: 2,
      },
      audio: {
        codec: 'OPUS',
        sample_rate: 24,
        pt: 110,
        max_bit_rate: 24,
        packet_time: 20,
      },
    },
  });
  assert.equal(reply.started, true);
  assert.equal(reply.native, false);
  assert.equal(spawns, 1);
  media.stopStream(sessionID);
});
