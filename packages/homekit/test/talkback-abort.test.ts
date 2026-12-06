/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { setTimeout as delay } from 'node:timers/promises';
import * as Hap from '@homebridge/hap-nodejs';
import { onTestFinished, test } from 'vitest';
import type { Entry, Live, MediaSession, Route } from '../src/contracts.js';
import { runCameraTalkLoop, syncCameraTalkback } from '../src/camera/talkback.js';
import { HomeKitCameras } from '../src/controller.js';
import { HomeKitMedia } from '../src/media.js';

function abortingWebBody(signal: AbortSignal): NodeReadableStream<Uint8Array> {
  return new NodeReadableStream<Uint8Array>({
    start(controller) {
      signal.addEventListener(
        'abort',
        () => {
          controller.error(new DOMException('This operation was aborted', 'AbortError'));
        },
        { once: true },
      );
    },
  });
}

function makeTestEntry(cameraId: string): Entry {
  const accessory = new Hap.Accessory('Outdoor Side Camera', Hap.uuid.generate(`test:${cameraId}`));
  const motion = new Hap.Service.MotionSensor('Camera Activity');
  accessory.addService(motion);
  const delegate: Hap.CameraStreamingDelegate & Hap.CameraRecordingDelegate = {
    handleSnapshotRequest: (_req, cb) => cb(undefined, Buffer.alloc(0)),
    prepareStream: (_req, cb) => cb(Error('unused')),
    handleStreamRequest: (_req, cb) => cb(),
    updateRecordingActive: () => {},
    updateRecordingConfiguration: () => {},
    handleRecordingStreamRequest: async function* () {},
    closeRecordingStream: () => {},
  };
  const controller = new Hap.CameraController({
    cameraStreamCount: 1,
    delegate,
    streamingOptions: {
      supportedCryptoSuites: [Hap.SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
      video: { codec: { profiles: [0], levels: [0] }, resolutions: [[1280, 720, 30]] },
      audio: {
        codecs: [
          { type: Hap.AudioStreamingCodecType.OPUS, samplerate: [16, 24], audioChannels: 1 },
        ],
        twoWayAudio: false,
      },
    },
    recording: {
      delegate,
      options: {
        prebufferLength: 4000,
        mediaContainerConfiguration: { type: 0, fragmentLength: 4000 },
        video: {
          type: 0,
          parameters: { profiles: [0], levels: [0] },
          resolutions: [[1280, 720, 15]],
        },
        audio: { codecs: [{ type: 0, samplerate: [1], audioChannels: 1 }] },
      },
    },
    sensors: { motion },
  });
  accessory.configureController(controller);
  return {
    cameraId,
    accessory,
    identity: { username: 'AA:BB:CC:DD:EE:FF', pincode: '123-45-678', setupID: 'ABCD' },
    motion,
    controller: controller as Entry['controller'],
    live: new Map(),
    recordStreams: new Map(),
    owner: 'homekit-0123456789abcdef',
    generation: 0,
    closed: false,
    talkAvailable: false,
  };
}

test('runCameraTalkLoop handles synchronous Readable.fromWeb AbortError without uncaught crash', async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtException', onUncaught);
  onTestFinished(() => {
    process.off('uncaughtException', onUncaught);
  });

  const controller = new AbortController();
  let streamCalled = false;
  let opened = 0;

  const sessionID = randomUUID();
  const route: Route = {
    name: 'Miku',
    context: {
      cameraId: 'camera.outdoor_side_camera',
      sessionId: randomUUID(),
      owner: 'hk-live-0123456789abcdef',
      address: '192.168.5.117',
    },
  };
  const entry = makeTestEntry('camera.outdoor_side_camera');
  const state: Live = {
    route,
    request: {
      sessionID,
      sourceAddress: '192.168.4.44',
      targetAddress: '192.168.4.100',
      addressVersion: 'ipv4',
      video: {
        port: 50000,
        srtpCryptoSuite: 0,
        srtp_key: Buffer.alloc(16),
        srtp_salt: Buffer.alloc(14),
      },
      audio: {
        port: 50002,
        srtpCryptoSuite: 0,
        srtp_key: Buffer.alloc(16),
        srtp_salt: Buffer.alloc(14),
      },
    },
    abort: controller,
  };

  const loop = runCameraTalkLoop(
    {
      registry: () => ({ cameras: [{ id: 'camera.outdoor_side_camera', available: true }] }),
      talkback: {
        available: async () => true,
        stream: async () => {
          streamCalled = true;
        },
      },
      binary: async (_route, _input, signal) => {
        opened++;
        return {
          stream: Readable.fromWeb(abortingWebBody(signal!)),
        };
      },
    },
    entry,
    state,
    controller.signal,
  );

  await delay(25);
  assert.equal(opened, 1);

  // Trigger synchronous AbortError from the Web ReadableStream after waitFirstChunk removes its listener.
  controller.abort();
  await loop;
  await delay(25);

  assert.equal(streamCalled, false);
  assert.deepEqual(uncaught, []);
});

test('HomeKitCameras.binary attaches permanent error sink on aborted talk web streams', async () => {
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => uncaught.push(error);
  process.on('uncaughtException', onUncaught);
  onTestFinished(() => {
    process.off('uncaughtException', onUncaught);
  });

  const controller = new AbortController();
  const bridge = new HomeKitCameras({
    config: { data: '/tmp/haus-homekit-unused' },
    store: { overrides: () => ({}) },
    identityStorage: {
      list: async () => [],
      save: async () => {},
      delete: async () => {},
    },
    cluster: { nodes: () => [], health: new Map() },
    sessions: {
      ensure: async () => {
        throw Error('unused');
      },
      ensureLive: async () => {
        throw Error('unused');
      },
      release: async () => {},
      advertiseHost: async () => '192.168.5.117',
    },
    registry: () => ({ cameras: [] }),
    activity: { status: () => ({ available: false, active: false }) },
    talkback: { available: async () => true, stream: async () => {} },
    json: async () => ({}) as never,
    request: async (_node, _path, options) =>
      new Response(abortingWebBody(options.signal!) as BodyInit, {
        status: 200,
        headers: { 'Content-Type': 'audio/webm' },
      }),
    resolveSource: () => ({ url: '' }),
    validateSource: async () => ({ url: '' }),
  });

  const route: Route = {
    node: {
      id: 'hub-miku-worker-01',
      name: 'Miku',
      url: 'http://192.168.5.117:8792',
      key: '0'.repeat(64),
      enabled: true,
      roles: ['stream'],
    },
    name: 'Miku',
    context: {
      cameraId: 'camera.outdoor_side_camera',
      sessionId: randomUUID(),
      owner: 'hk-live-0123456789abcdef',
      address: '192.168.5.117',
    },
  };

  const { stream } = await bridge.binary(
    route,
    { action: 'talk', sessionID: randomUUID() },
    controller.signal,
  );
  assert.ok(stream);
  controller.abort();
  await delay(25);

  assert.deepEqual(uncaught, []);
});

test('HomeKitMedia releases claimed talk stream when consumer aborts mid-session', async () => {
  const media = new HomeKitMedia({
    input: async () => 'rtsp://127.0.0.1:8554/live',
    rtpPortRange: [0, 0],
  });
  onTestFinished(() => media.stop());

  const sessionId = randomUUID();
  const owner = 'hk-live-0123456789abcdef';
  const initialTalk = new PassThrough();
  const session: MediaSession = {
    context: {
      cameraId: 'camera.outdoor_side_camera',
      sessionId,
      owner,
      address: '192.168.5.117',
    },
    request: {
      sessionID: sessionId,
      targetAddress: '192.168.4.100',
      video: { port: 50000, srtpCryptoSuite: 0, key: '0'.repeat(32), salt: '0'.repeat(28) },
      audio: { port: 50002, srtpCryptoSuite: 0, key: '0'.repeat(32), salt: '0'.repeat(28) },
    },
    until: Date.now() + 30000,
    ssrc: { audio: 1, video: 2 },
    sockets: {},
    senders: {},
    forward: true,
    talk: initialTalk,
    talkClaimed: false,
    children: new Set(),
  };
  media.streams.set(sessionId, session);

  const firstAbort = new AbortController();
  const first = (await media.command(
    {
      action: 'talk',
      cameraId: 'camera.outdoor_side_camera',
      sessionId,
      owner,
      address: '192.168.5.117',
      sessionID: sessionId,
    },
    firstAbort.signal,
  )) as { stream: Readable };
  assert.equal(first.stream, initialTalk);
  assert.equal(session.talkClaimed, true);

  // Consumer disconnects (e.g. speaker muted or HTTP timeout) -> talk slot re-arms cleanly.
  firstAbort.abort();
  assert.equal(session.talkClaimed, false);
  assert.notEqual(session.talk, initialTalk);

  const secondAbort = new AbortController();
  const second = (await media.command(
    {
      action: 'talk',
      cameraId: 'camera.outdoor_side_camera',
      sessionId,
      owner,
      address: '192.168.5.117',
      sessionID: sessionId,
    },
    secondAbort.signal,
  )) as { stream: Readable };
  assert.equal(second.stream, session.talk);
  secondAbort.abort();
});

test('syncCameraTalkback adds Service.Speaker with Mute initialized to false and Volume to 100', () => {
  const entry = makeTestEntry('camera.outdoor_side_camera_speaker');
  assert.equal(entry.accessory.getService(Hap.Service.Speaker), undefined);

  syncCameraTalkback(entry, Hap, true);
  assert.equal(entry.talkAvailable, true);
  const speaker = entry.accessory.getService(Hap.Service.Speaker);
  assert.ok(speaker);
  assert.equal(speaker.getCharacteristic(Hap.Characteristic.Mute).value, false);
  assert.equal(speaker.getCharacteristic(Hap.Characteristic.Volume).value, 100);
});
