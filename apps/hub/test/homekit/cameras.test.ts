/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, test, onTestFinished } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  HomeKitCameras,
  homekitSettings,
  recordingProfile,
  type HomeKitCamerasOptions,
} from '@haus/hub/homekit';

let sharedHapRoot = '';
beforeAll(async () => {
  sharedHapRoot = await mkdtemp(join(tmpdir(), 'haus-hap-'));
});
afterAll(async () => {
  if (sharedHapRoot) await rm(sharedHapRoot, { recursive: true, force: true });
});

const stubNode = {
  id: 'n',
  name: 'Node',
  url: 'http://127.0.0.1',
  key: 'k',
  enabled: true,
  roles: [] as string[],
};
const stubSessions: HomeKitCamerasOptions['sessions'] = {
  ensure: async () => ({ id: 'stub', node: stubNode }),
  ensureLive: async () => ({ id: 'stub', node: stubNode }),
  release: async () => {},
  advertiseHost: async () => '127.0.0.1',
};

test('each opted-in camera has its own stable HAP identity and canonical motion; privacy cancels older media', async () => {
  const root = sharedHapRoot;
  const cameras = [
    { id: 'camera.outside', name: 'Outside', available: true },
    { id: 'camera.inside', name: 'Inside', available: true },
  ];
  const settings: Record<string, { homekit: { enabled: boolean; processor: string } }> = {
    'camera.outside': { homekit: { enabled: true, processor: 'auto' } },
  };
  let active = false;
  const lights: Record<'indicator' | 'nightVision', boolean> = {
    indicator: false,
    nightVision: false,
  };
  const homekit = await new HomeKitCameras({
    config: { data: root },
    store: { overrides: () => settings },
    registry: () => ({ cameras }),
    cluster: { nodes: () => [], health: new Map() },
    sessions: stubSessions,
    activity: { status: () => ({ available: true, active }) },
    talkback: { available: async () => true, stream: async () => {} },
    operating: {
      read: () =>
        Object.fromEntries(
          Object.entries(lights).map(([role, value]) => [
            role,
            { id: role, value, available: true },
          ]),
        ),
      write: async (_cameraId, role, _entityId, value) => {
        lights[role as 'indicator' | 'nightVision'] = value;
      },
    },
  }).initialize();
  onTestFinished(async () => {
    await homekit.stop();
  });
  const entry = await homekit.create(cameras[0]);
  const identity = await homekit.identity(cameras[0].id);
  assert.deepEqual(await homekit.identity(cameras[0].id), identity);
  assert.notEqual((await homekit.identity(cameras[1].id)).username, identity.username);
  assert.equal(homekit.status(cameras[1].id).enabled, false);
  assert.match(identity.pincode, /^\d{3}-\d{2}-\d{3}$/);
  active = true;
  await homekit.tick();
  assert.equal(
    entry.motion.getCharacteristic(homekit.hap.Characteristic.MotionDetected).value,
    true,
  );
  assert.equal(
    entry.accessory.services.filter(
      (service) => service.UUID === homekit.hap.Service.MotionSensor.UUID,
    ).length,
    1,
  );
  const operating = entry.controller.recordingManagement.operatingModeService;
  const nightVision = operating.getCharacteristic(homekit.hap.Characteristic.NightVision);
  const indicator = operating.getCharacteristic(
    homekit.hap.Characteristic.CameraOperatingModeIndicator,
  );
  lights.nightVision = true;
  await homekit.tick();
  assert.equal(await nightVision.handleGetRequest(), true);
  await nightVision.handleSetRequest(false);
  assert.equal(lights.nightVision, false);
  await indicator.handleSetRequest(1);
  assert.equal(lights.indicator, true);
  lights.indicator = false;
  await homekit.tick();
  assert.equal(await indicator.handleGetRequest(), 0);
  const commands: Array<{ action?: string; configuration?: unknown; generation?: number }> = [];
  entry.updating = true;
  entry.recordRoute = {
    name: 'home',
    context: {
      owner: entry.owner,
      cameraId: cameras[0]!.id,
      sessionId: 'record-1',
      address: '127.0.0.1',
    },
    local: {
      command: async (value) => {
        commands.push(value as { action?: string; configuration?: unknown; generation?: number });
        return { active: false };
      },
      stop: async () => {},
    } as NonNullable<NonNullable<typeof entry.recordRoute>['local']>,
  };
  const controller = new AbortController();
  entry.recordStreams.set(1, controller);
  entry.controller.recordingManagement.recordingManagementService
    .getCharacteristic(homekit.hap.Characteristic.RecordingAudioActive)
    .updateValue(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.signal.aborted, true);
  assert.ok(
    commands.some(
      (command) =>
        command.action === 'configure' &&
        command.configuration === null &&
        command.generation === entry.generation,
    ),
  );
  entry.recordStreams.clear();
  entry.recordRoute = undefined;
  entry.updating = false;

  const paired = homekit.hap.AccessoryInfo.create(identity.username);
  paired.addPairedClient('fixture-controller', Buffer.alloc(32, 1), 1);
  paired.save();
  assert.equal(homekit.status(cameras[0].id).paired, true);
  assert.deepEqual(await homekit.pairing(cameras[0].id), { paired: true });
  const other = await homekit.identity(cameras[1].id);
  assert.equal((await homekit.managePairing(cameras[0].id, 'reset')).paired, false);
  assert.equal(homekit.hap.AccessoryInfo.load(identity.username), null);
  assert.notEqual((await homekit.identity(cameras[0].id)).username, identity.username);
  assert.deepEqual(await homekit.identity(cameras[1].id), other);
  assert.equal(settings[cameras[0]!.id]!.homekit.enabled, true);
});

test('HomeKit policy is explicit and recording audio follows the controller configuration', () => {
  assert.deepEqual(homekitSettings({ enabled: false, processor: 'auto' }), {
    enabled: false,
    processor: 'auto',
  });
  assert.throws(
    () => homekitSettings({ enabled: true, processor: 'http://remote' }),
    /invalid_homekit_settings/,
  );
  const profile = recordingProfile(
    {
      prebufferLength: 8000,
      eventTriggerTypes: [1],
      mediaContainerConfiguration: { type: 0, fragmentLength: 4000 },
      videoCodec: {
        type: 0,
        resolution: [1280, 720, 30],
        parameters: { bitRate: 1000, profile: 1, level: 2, iFrameInterval: 4000 },
      },
      audioCodec: { type: 0, samplerate: 1, bitrate: 32 },
    },
    false,
  );
  assert.equal(profile.audio, false);
  assert.equal(profile.audioRate, 16000);
  assert.equal(profile.prebufferLength, 8000);
});

test('HomeKit stream reconfiguration closes the old talk receiver before attaching the replacement', async () => {
  const bridge = Object.create(HomeKitCameras.prototype) as {
    cameraActive: () => boolean;
    hap: { Service: Record<string, unknown>; Characteristic: Record<string, unknown> };
    call: () => Promise<void>;
    release: () => Promise<void>;
    talk: (_entry: unknown, _state: unknown, signal: AbortSignal) => Promise<void>;
    stream: (entry: unknown, req: Record<string, unknown>) => Promise<void>;
    stopLive: (entry: unknown, sessionID: string) => Promise<void>;
  };
  const signals: AbortSignal[] = [];
  bridge.cameraActive = () => true;
  bridge.hap = { Service: {}, Characteristic: {} };
  bridge.call = async () => {};
  bridge.release = async () => {};
  bridge.talk = async (_entry: unknown, _state: unknown, signal: AbortSignal) => {
    signals.push(signal);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  };
  const state = { route: {}, request: { sessionID: 'fixture' }, abort: new AbortController() };
  const entry = {
    accessory: { getService: () => undefined },
    talkAvailable: true,
    live: new Map([['fixture', state]]),
  };
  await bridge.stream(entry, { type: 'start', sessionID: 'fixture', video: { width: 640 } });
  await bridge.stream(entry, { type: 'reconfigure', sessionID: 'fixture', video: { width: 1280 } });
  assert.equal(signals.length, 2);
  assert.equal(signals[0]!.aborted, true);
  assert.equal(signals[1]!.aborted, false);
  await bridge.stopLive(entry, 'fixture');
  assert.equal(signals[1]!.aborted, true);
});

test('AccessoryInformation uses real manufacturer, model, and canonical Haus ID as serial number and syncs updates', async () => {
  const root = sharedHapRoot;
  const cameras = [
    {
      id: 'camera.outdoor_camera',
      name: 'Outdoor Camera',
      manufacturer: 'Aqara',
      model: 'Camera G2H Pro',
      hausId: 'camera::outdoor:outdoor-camera',
      available: true,
    },
  ];
  const settings = {
    'camera.outdoor_camera': { homekit: { enabled: true, processor: 'auto' } },
  };
  const homekit = await new HomeKitCameras({
    config: { data: root },
    store: { overrides: () => settings },
    registry: () => ({ cameras }),
    cluster: { nodes: () => [], health: new Map() },
    sessions: stubSessions,
    activity: { status: () => ({ available: true, active: false }) },
    talkback: { available: async () => false, stream: async () => {} },
  }).initialize();
  onTestFinished(async () => {
    await homekit.stop();
  });

  const entry = await homekit.create(cameras[0]!);
  const info = entry.accessory.getService(homekit.hap.Service.AccessoryInformation)!;
  assert.equal(info.getCharacteristic(homekit.hap.Characteristic.Manufacturer).value, 'Aqara');
  assert.equal(info.getCharacteristic(homekit.hap.Characteristic.Model).value, 'Camera G2H Pro');
  assert.equal(
    info.getCharacteristic(homekit.hap.Characteristic.SerialNumber).value,
    'camera::outdoor:outdoor-camera',
  );
  assert.equal(info.getCharacteristic(homekit.hap.Characteristic.Name).value, 'Outdoor Camera');

  cameras[0] = {
    ...cameras[0]!,
    name: 'Front Yard Camera',
    hausId: 'camera::front-yard:front-yard-camera',
  };
  await homekit.tick();
  assert.equal(
    info.getCharacteristic(homekit.hap.Characteristic.SerialNumber).value,
    'camera::front-yard:front-yard-camera',
  );
  assert.equal(info.getCharacteristic(homekit.hap.Characteristic.Name).value, 'Front Yard Camera');
});

test('local-camera-runtime routes cleanly, IPv6 prepareStream omits IPv4 addressOverride, and HKSV handles races & stale lastActivity', async () => {
  const root = sharedHapRoot;
  let now = 200_000;
  let active = false;
  const cameras = [{ id: 'camera.garden', name: 'Garden', available: true }];
  const settings = { 'camera.garden': { homekit: { enabled: true, processor: 'auto' } } };
  const localRuntimeNode = {
    id: 'local-camera-runtime',
    url: 'http://127.0.0.1:8790',
    key: 'local-key',
    enabled: true,
    roles: ['stream'],
  };
  const calls: Array<Record<string, unknown>> = [];
  const homekit = await new HomeKitCameras({
    config: { data: root },
    now: () => now,
    store: { overrides: () => settings },
    registry: () => ({ cameras }),
    cluster: { nodes: () => [], health: new Map() },
    sessions: {
      localNode: { node: localRuntimeNode },
      ensure: async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return { id: '00000000-0000-4000-8000-000000000001', node: localRuntimeNode };
      },
      ensureLive: async () => ({
        id: '00000000-0000-4000-8000-000000000001',
        node: localRuntimeNode,
      }),
      release: async () => {},
      advertiseHost: async () => '192.168.1.10',
    },
    activity: { status: () => ({ available: true, active }) },
    talkback: { available: async () => false, stream: async () => {} },
  }).initialize();
  homekit.json = (async (_node, _path, options) => {
    const data = options.data as Record<string, unknown>;
    calls.push(data);
    if (data.action === 'prepare') {
      return {
        addressOverride: '192.168.1.10',
        video: { port: 41000, ssrc: 12345 },
        audio: { port: 41001, ssrc: 12346 },
      };
    }
    if (data.action === 'configure') return { active: true, ready: true };
    if (data.action === 'open')
      return { readerId: 'reader-1', cursor: 0, data: Buffer.from('init').toString('base64') };
    if (data.action === 'next') {
      const nextCursor = Number(data.cursor ?? 0) + 1;
      if (nextCursor > 1) now += 11_000;
      return { cursor: nextCursor, data: Buffer.from(`frag-${nextCursor}`).toString('base64') };
    }
    return { ok: true };
  }) as typeof homekit.json;
  onTestFinished(async () => {
    await homekit.stop();
  });

  const entry = await homekit.create(cameras[0]!);
  // IPv6 prepareStream on local-camera-runtime must omit IPv4 addressOverride.
  const prepared = await homekit.prepare(entry, {
    sessionID: '00000000-0000-4000-8000-000000000099',
    sourceAddress: 'fe80::2',
    targetAddress: 'fe80::1',
    addressVersion: 'ipv6',
    video: {
      port: 50000,
      srtpCryptoSuite: 0,
      srtp_key: Buffer.alloc(16, 1),
      srtp_salt: Buffer.alloc(14, 2),
    },
    audio: {
      port: 50002,
      srtpCryptoSuite: 0,
      srtp_key: Buffer.alloc(16, 3),
      srtp_salt: Buffer.alloc(14, 4),
    },
  });
  assert.equal(prepared.addressOverride, undefined);
  await homekit.stopLive(entry, '00000000-0000-4000-8000-000000000099');

  // Immediate syncMotion updates MotionDetected without waiting for periodic tick().
  active = true;
  homekit.syncMotion('camera.garden');
  assert.equal(
    entry.motion.getCharacteristic(homekit.hap.Characteristic.MotionDetected).value,
    true,
  );
  active = false;
  homekit.syncMotion('camera.garden');
  assert.equal(
    entry.motion.getCharacteristic(homekit.hap.Characteristic.MotionDetected).value,
    false,
  );

  // Back-to-back updateRecordingConfiguration + updateRecordingActive(true) must not drop activation.
  const cfg = {
    prebufferLength: 8000,
    eventTriggerTypes: [1],
    mediaContainerConfiguration: { type: 0, fragmentLength: 4000 },
    videoCodec: {
      type: 0,
      resolution: [1280, 720, 30] as [number, number, number],
      parameters: { bitRate: 1000, profile: 1, level: 2, iFrameInterval: 4000 },
    },
    audioCodec: { type: 0, samplerate: 1, bitrate: 32000 },
  };
  assert.equal(recordingProfile(cfg, true).audioBitrate, 32);
  entry.configuration = cfg;
  ++entry.generation;
  const firstUpdate = homekit.updateRecording(entry);
  entry.recordingActive = true;
  ++entry.generation;
  await homekit.updateRecording(entry);
  await firstUpdate;
  assert.ok(calls.some((call) => call.action === 'configure' && call.configuration !== null));
  assert.equal(entry.prebufferReady, true);

  // Stale lastActivity from 60s ago must not terminate fragment #1 of a new HKSV recording.
  entry.lastActivity = now - 60_000;
  const yielded: Array<{ data: string; isLast: boolean }> = [];
  for await (const packet of homekit.recording(entry, 1)) {
    yielded.push({ data: packet.data.toString('utf8'), isLast: packet.isLast });
  }
  assert.deepEqual(yielded, [
    { data: 'init', isLast: false },
    { data: 'frag-1', isLast: false },
    { data: 'frag-2', isLast: true },
  ]);
});

test('talkback dynamically adds Speaker service, speaker-change preserves live video, and talk starts lazily on audio bytes', async () => {
  let now = 500_000;
  let talkReady = false;
  const talkStreams: Buffer[] = [];
  const cameras = [{ id: 'camera.side_eufy', name: 'Outdoor Side Camera', available: true }];
  const settings = { 'camera.side_eufy': { homekit: { enabled: true, processor: 'auto' } } };
  const homekit = await new HomeKitCameras({
    config: { data: sharedHapRoot },
    now: () => now,
    store: { overrides: () => settings },
    registry: () => ({ cameras }),
    cluster: { nodes: () => [], health: new Map() },
    sessions: stubSessions,
    activity: { status: () => ({ available: true, active: false }) },
    talkback: {
      available: async () => talkReady,
      stream: async (_camera: unknown, _registry: unknown, req: AsyncIterable<Uint8Array>) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        talkStreams.push(Buffer.concat(chunks));
      },
    },
  }).initialize();
  onTestFinished(async () => {
    await homekit.stop();
  });

  const entry = await homekit.create(cameras[0]!);
  assert.equal(entry.talkAvailable, false);
  assert.equal(entry.accessory.getService(homekit.hap.Service.Speaker), undefined);

  // Talkback comes online later (e.g. Eufy WS app finishes starting): reconcile adds Speaker dynamically.
  talkReady = true;
  now += 16_000;
  await homekit.tick();
  assert.equal(entry.talkAvailable, true);
  assert.ok(entry.accessory.getService(homekit.hap.Service.Speaker));

  // Verify speaker-change does NOT kill an active live stream and talk() waits for actual audio bytes.
  const burst = new PassThrough();
  let binaryCalls = 0;
  homekit.binary = (async () => {
    binaryCalls++;
    if (binaryCalls === 1) return { stream: burst };
    return { stream: new PassThrough() };
  }) as typeof homekit.binary;
  const state = {
    route: {
      name: 'local',
      context: {
        cameraId: 'camera.side_eufy',
        sessionId: '00000000-0000-4000-8000-000000000002',
        owner: 'hk-live-test-owner-12345',
        address: '127.0.0.1',
      },
    },
    request: { sessionID: '00000000-0000-4000-8000-000000000055' },
    abort: new AbortController(),
  };
  entry.live.set(
    state.request.sessionID,
    state as unknown as Parameters<typeof homekit.talk>[1],
  );
  // Emit speaker-change(false): attaches talk WITHOUT calling forceStopStreamingSession.
  entry.controller.emit('speaker-change', false, 100);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(entry.live.has(state.request.sessionID), true);
  assert.equal(talkStreams.length, 0); // No audio sent yet -> Eufy/RTMP talkback NOT opened prematurely.
  burst.end(Buffer.from('webm-audio-burst'));
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(talkStreams.length, 1);
  assert.equal(talkStreams[0]!.toString('utf8'), 'webm-audio-burst');
  // Muting speaker aborts ONLY talk, keeping live video session intact.
  entry.controller.emit('speaker-change', true, 100);
  assert.equal(entry.live.has(state.request.sessionID), true);
  state.abort.abort();
  entry.live.clear();
});
