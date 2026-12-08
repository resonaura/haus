/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as Hap from '@homebridge/hap-nodejs';
import { test } from 'vitest';
import type { Entry, Node, Route, SourceSession } from '../src/contracts.js';
import { HomeKitMedia } from '../src/media.js';
import { updateHomeKitRecording, type RecordingBridgeHost } from '../src/camera/recording.js';
import { resolveHomeKitRoute, type RouteHost } from '../src/camera/route.js';

const CAMERA_ID = 'camera.outdoor_side_camera';

const WORKER_NODE: Node = {
  id: 'hub-miku-worker-01',
  name: 'Miku',
  url: 'http://192.168.5.117:8792',
  key: '0'.repeat(64),
  enabled: true,
  roles: ['stream', 'nvr'],
};

function makeEntry(overrides: Partial<Entry> = {}): Entry {
  const recordingManagementService = new Hap.Service.CameraRecordingManagement();
  recordingManagementService.updateCharacteristic(Hap.Characteristic.RecordingAudioActive, 1);
  const operatingModeService = new Hap.Service.CameraOperatingMode();
  operatingModeService.updateCharacteristic(Hap.Characteristic.HomeKitCameraActive, 1);

  return {
    cameraId: CAMERA_ID,
    accessory: new Hap.Accessory('Outdoor Side Camera', Hap.uuid.generate(CAMERA_ID)),
    identity: { username: 'AA:BB:CC:DD:EE:FF', pincode: '123-45-678', setupID: 'HAUS' },
    motion: new Hap.Service.MotionSensor(),
    controller: {
      recordingManagement: {
        recordingManagementService,
        operatingModeService,
      },
    } as Entry['controller'],
    live: new Map(),
    recordStreams: new Map(),
    owner: 'hk-record-outdoor-side',
    generation: 1,
    closed: false,
    recordingActive: true,
    configuration: {
      prebufferLength: 4000,
      eventTriggerTypes: [Hap.EventTriggerOption.MOTION],
      mediaContainerConfiguration: { type: 0, fragmentLength: 4000 },
      videoCodec: {
        type: 0,
        parameters: { profile: 0, level: 2, bitRate: 2000, iFrameInterval: 4000 },
        resolution: [1920, 1080, 30],
      },
      audioCodec: { type: 0, audioChannels: 1, bitrateMode: 0, bitrate: 24, samplerate: 1 },
    },
    ...overrides,
  };
}

function makeRouteHost(overrides: Partial<RouteHost> = {}): {
  host: RouteHost;
  localWorkerCalls: () => number;
  resolveSourceCalls: () => number;
  released: Array<{ cameraId: string; owner: string }>;
} {
  let localWorkerCount = 0;
  let resolveSourceCount = 0;
  const released: Array<{ cameraId: string; owner: string }> = [];
  const localWorkerStub = new HomeKitMedia({ input: async () => 'rtsp://127.0.0.1:554/unused' });

  const host: RouteHost = {
    cluster: {
      nodes: () => [WORKER_NODE],
      health: new Map([[WORKER_NODE.id, { remote: { features: { homekitMedia: true } } }]]),
    },
    sessions: {
      ensure: async () => ({ id: randomUUID(), node: WORKER_NODE }),
      ensureLive: async () => ({ id: randomUUID(), node: WORKER_NODE }),
      release: async (cameraId, owner) => {
        released.push({ cameraId, owner });
      },
      advertiseHost: async () => '192.168.5.117',
    },
    registry: () => ({ cameras: [{ id: CAMERA_ID, name: 'Outdoor Side', available: true }] }),
    resolveSource: () => {
      resolveSourceCount++;
      return { url: 'rtsp://192.168.4.22/live0' };
    },
    localInputs: new Map(),
    settings: () => ({ enabled: true, processor: 'auto' }),
    cameraActive: () => true,
    address: () => '192.168.4.44',
    localWorker: async () => {
      localWorkerCount++;
      return localWorkerStub;
    },
    ...overrides,
  };

  return {
    host,
    localWorkerCalls: () => localWorkerCount,
    resolveSourceCalls: () => resolveSourceCount,
    released,
  };
}

test('resolveHomeKitRoute(auto) preserves single camera owner and never falls back to localRoute when a remote stream worker is configured', async () => {
  const { host, localWorkerCalls, resolveSourceCalls } = makeRouteHost({
    sessions: {
      ensure: async () => {
        throw new Error('camera_nvr_required');
      },
      ensureLive: async () => {
        throw new Error('camera_nvr_required');
      },
      release: async () => {},
      advertiseHost: async () => '192.168.5.117',
    },
  });

  await assert.rejects(
    resolveHomeKitRoute(host, makeEntry(), 'hk-record-outdoor-side', false),
    /HomeKit media is unavailable/,
  );
  await assert.rejects(
    resolveHomeKitRoute(host, makeEntry(), 'hk-live-test', true),
    /HomeKit media is unavailable/,
  );
  assert.equal(localWorkerCalls(), 0, 'hub must not spawn local HomeKit encoder');
  assert.equal(resolveSourceCalls(), 0, 'hub must not resolve direct camera RTSP URL');
});

test('resolveHomeKitRoute(auto) rejects instead of falling back locally when the remote worker lacks homekitMedia', async () => {
  const { host, localWorkerCalls, released } = makeRouteHost({
    cluster: {
      nodes: () => [WORKER_NODE],
      health: new Map([[WORKER_NODE.id, { remote: { features: { homekitMedia: false } } }]]),
    },
  });

  await assert.rejects(
    resolveHomeKitRoute(host, makeEntry(), 'hk-record-outdoor-side', false),
    /HomeKit media is unavailable/,
  );
  assert.equal(localWorkerCalls(), 0);
  assert.deepEqual(released, [{ cameraId: CAMERA_ID, owner: 'hk-record-outdoor-side' }]);
});

test('resolveHomeKitRoute(auto) still uses localRoute on standalone hubs with no remote stream workers', async () => {
  const { host, localWorkerCalls, resolveSourceCalls } = makeRouteHost({
    cluster: { nodes: () => [], health: new Map() },
  });

  const route = await resolveHomeKitRoute(host, makeEntry(), 'hk-record-outdoor-side', false);
  assert.ok(route.local);
  assert.equal(localWorkerCalls(), 1);
  assert.equal(resolveSourceCalls(), 1);
});

test('resolveHomeKitRoute(home) still honors an explicit local processor override', async () => {
  const { host, localWorkerCalls, resolveSourceCalls } = makeRouteHost({
    settings: () => ({ enabled: true, processor: 'home' }),
  });

  const route = await resolveHomeKitRoute(host, makeEntry(), 'hk-record-outdoor-side', false);
  assert.ok(route.local);
  assert.equal(localWorkerCalls(), 1);
  assert.equal(resolveSourceCalls(), 1);
});

test('updateHomeKitRecording migrates an existing local recording route to a recovered remote worker once idle', async () => {
  const localWorkerStub = new HomeKitMedia({ input: async () => 'rtsp://127.0.0.1:554/unused' });
  const localRoute: Route = {
    local: localWorkerStub,
    name: 'Haus Hub',
    context: {
      cameraId: CAMERA_ID,
      sessionId: randomUUID(),
      owner: 'hk-record-outdoor-side',
      address: '192.168.4.44',
    },
  };
  const remoteSession: SourceSession = { id: randomUUID(), node: WORKER_NODE };
  const remoteRoute: Route = {
    node: WORKER_NODE,
    source: remoteSession,
    name: 'Miku',
    context: {
      cameraId: CAMERA_ID,
      sessionId: remoteSession.id,
      owner: 'hk-record-outdoor-side',
      address: '192.168.5.117',
    },
  };

  const entry = makeEntry({ recordRoute: localRoute });
  const configured: Array<{ routeName: string; configuration: unknown }> = [];
  const released: string[] = [];

  const host: RecordingBridgeHost = {
    hap: Hap,
    cluster: {
      nodes: () => [WORKER_NODE],
      health: new Map([[WORKER_NODE.id, { remote: { features: { homekitMedia: true } } }]]),
    },
    sessions: {
      ensure: async () => remoteSession,
      ensureLive: async () => remoteSession,
      release: async () => {},
      advertiseHost: async () => '192.168.5.117',
    },
    registry: () => ({ cameras: [{ id: CAMERA_ID, name: 'Outdoor Side', available: true }] }),
    activity: { status: () => ({ available: true, active: false }) },
    now: () => 1_700_000_000_000,
    settings: () => ({ enabled: true, processor: 'auto' }),
    cameraActive: () => true,
    route: async () => remoteRoute,
    call: async <T = { ready: boolean }>(route: Route, input: object) => {
      const payload = input as { configuration?: unknown };
      configured.push({ routeName: route.name, configuration: payload.configuration });
      return { ready: true } as T;
    },
    release: async (route) => {
      released.push(route.name);
    },
    stopRecordingNow: () => {},
    updateRecording: async () => {},
  };

  // First, keep the existing local route untouched while an active upload stream is reading it.
  const activeUpload = new AbortController();
  entry.recordStreams.set(1, activeUpload);
  entry.fingerprint = JSON.stringify([
    'auto',
    {
      video: { width: 1920, height: 1080, fps: 30, bitrate: 2000, profile: 0, level: 2 },
      fragmentLength: 4000,
      prebufferLength: 4000,
      audio: true,
      audioRate: 16000,
      audioBitrate: 24,
    },
  ]);
  await updateHomeKitRecording(host, entry);
  assert.equal(entry.recordRoute, localRoute, 'must not disrupt an active HKSV upload');
  assert.deepEqual(released, []);

  // Once the upload finishes, the next tick stops and releases localRoute and migrates to Miku.
  entry.recordStreams.clear();
  entry.generation++;
  await updateHomeKitRecording(host, entry);

  assert.deepEqual(released, ['Haus Hub']);
  assert.equal(entry.recordRoute, remoteRoute);
  assert.equal(entry.prebufferReady, true);
  assert.equal(configured[0]?.routeName, 'Haus Hub');
  assert.equal(configured[0]?.configuration, null);
  assert.equal(configured[1]?.routeName, 'Miku');
  assert.notEqual(configured[1]?.configuration, null);
});
