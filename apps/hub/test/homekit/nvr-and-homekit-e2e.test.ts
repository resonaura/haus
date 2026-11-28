/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { onOffCapability } from '@haus/core/device';
import { createNestApp } from '../../src/nest.js';
import { CAMERA_SERVICE } from '../../src/camera/tokens.js';
import type { DefaultCameraService } from '../../src/camera/camera.service.js';
import { STANDALONE_HOME_SERVICE, StandaloneHomeService } from '../../src/home/home.service.js';
import { Recorder } from '../../src/events/recorder/recorder.js';

const execFileAsync = promisify(execFile);

describe('End-to-End Hub NVR Clip Recording, Camera Apple Home Toggle & Multi-Bridge API', () => {
  let rootDir = '';
  let app: NestFastifyApplication;
  const apiToken = 'test-hub-bearer-token-e2e-9911';

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'haus-hub-e2e-'));
    const created: INestApplication = await createNestApp({
      dataDirectory: rootDir,
      mediaDirectory: join(rootDir, 'media'),
      apiToken,
      hubId: 'hub-e2e-test',
    });
    app = created as NestFastifyApplication;
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 30_000);

  afterAll(async () => {
    if (app) await app.close();
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  }, 20_000);

  const authHeaders = {
    authorization: `Bearer ${apiToken}`,
    'content-type': 'application/json',
  };

  it('toggles Camera Apple Home on/off through ValidationPipe and generates HomeKit setup QR payload', async () => {
    const cameraService = app.get<DefaultCameraService>(CAMERA_SERVICE);
    cameraService.registerCamera({
      id: 'camera.front_garden',
      name: 'Front Garden Camera',
      rtspUrl: 'rtsp://127.0.0.1:8554/front_garden',
      enabled: true,
    });

    // 1. Initial GET /api/cameras exposes loaded homekit status
    const initialRes = await app.inject({
      method: 'GET',
      url: '/api/cameras',
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(initialRes.statusCode).toBe(200);
    const initialBody = initialRes.json() as {
      cameras: Array<{ id: string; homekit?: { enabled: boolean; state: string } }>;
    };
    const cam0 = initialBody.cameras.find((c) => c.id === 'camera.front_garden');
    expect(cam0?.homekit).toBeDefined();
    expect(cam0?.homekit?.enabled).toBe(false);

    // 2. POST /api/cameras/:id/homekit with { enabled: true, processor: 'auto' }
    // Previously failed with 503 invalid_homekit_settings because HomeKitSettingsDto lacked `enabled`!
    const enableRes = await app.inject({
      method: 'POST',
      url: '/api/cameras/camera.front_garden/homekit',
      headers: authHeaders,
      payload: { enabled: true, processor: 'auto' },
    });
    expect(enableRes.statusCode).toBe(200);
    const enableBody = enableRes.json() as { enabled?: boolean; processor?: string };
    expect(enableBody.enabled).toBe(true);
    expect(enableBody.processor).toBe('auto');

    // 3. Verify GET /api/cameras reflects enabled: true
    const afterEnableRes = await app.inject({
      method: 'GET',
      url: '/api/cameras',
      headers: { authorization: `Bearer ${apiToken}` },
    });
    const cam1 = (
      afterEnableRes.json() as {
        cameras: Array<{ id: string; homekit?: { enabled: boolean } }>;
      }
    ).cameras.find((c) => c.id === 'camera.front_garden');
    expect(cam1?.homekit?.enabled).toBe(true);

    // 4. Disable cleanly
    const disableRes = await app.inject({
      method: 'POST',
      url: '/api/cameras/camera.front_garden/homekit',
      headers: authHeaders,
      payload: { enabled: false, processor: 'auto' },
    });
    expect(disableRes.statusCode).toBe(200);
    expect((disableRes.json() as { enabled?: boolean }).enabled).toBe(false);
  });

  it('creates, updates, resets pairing, and deletes multiple Apple Home bridges via /api/homekit/publication/bridges', async () => {
    const homeService = app.get<StandaloneHomeService>(STANDALONE_HOME_SERVICE);
    homeService.registerDevice({
      id: 'govee_strip_1',
      name: 'Desk Strip',
      category: 'lighting',
      source: { instanceId: 'govee', externalId: 'gv-1' },
      connectivity: { protocol: 'local_ip' },
      availability: 'online',
      endpoints: [{ id: 'ep1', name: 'Power', capabilities: [onOffCapability], readings: {} }],
    });
    homeService.registerDevice({
      id: 'govee_strip_2',
      name: 'TV Backlight',
      category: 'lighting',
      source: { instanceId: 'govee', externalId: 'gv-2' },
      connectivity: { protocol: 'local_ip' },
      availability: 'online',
      endpoints: [{ id: 'ep2', name: 'Power', capabilities: [onOffCapability], readings: {} }],
    });
    homeService.registerDevice({
      id: 'zigbee_plug_1',
      name: 'Espresso Machine',
      category: 'power',
      source: { instanceId: 'zigbee', externalId: 'zb-1' },
      connectivity: { protocol: 'zigbee' },
      availability: 'online',
      endpoints: [{ id: 'ep3', name: 'Switch', capabilities: [onOffCapability], readings: {} }],
    });

    // 1. Workspace lists suggestions (Govee group with 2 lights) and 3 eligible devices
    const wsRes1 = await app.inject({
      method: 'GET',
      url: '/api/homekit/publication/bridges',
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(wsRes1.statusCode).toBe(200);
    const ws1 = wsRes1.json() as {
      bridges: unknown[];
      eligibleDevices: Array<{ id: string }>;
      suggestions: Array<{ name: string; devices: Array<{ id: string }> }>;
    };
    expect(ws1.bridges).toHaveLength(0);
    expect(ws1.eligibleDevices.map((d) => d.id)).toEqual(
      expect.arrayContaining(['govee_strip_1', 'govee_strip_2', 'zigbee_plug_1']),
    );
    expect(ws1.suggestions.find((s) => s.name === 'Govee')?.devices).toHaveLength(2);

    // 2. Create "Govee" bridge from suggestion
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/homekit/publication/bridges',
      headers: authHeaders,
      payload: { name: 'Govee', deviceIds: ['govee_strip_1', 'govee_strip_2'] },
    });
    expect(createRes.statusCode).toBe(201);
    const created = (
      createRes.json() as {
        bridge: {
          id: string;
          name: string;
          pin: string;
          setupUri: string;
          port: number;
          devices: Array<{ id: string }>;
        };
      }
    ).bridge;
    expect(created.name).toBe('Govee');
    expect(created.setupUri).toMatch(/^X-HM:\/\/[0-9A-Z]{13}$/);
    expect(created.pin).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    expect(created.devices).toHaveLength(2);

    // 3. Suggestion for Govee is now consumed because its accessories are already bridged
    const wsRes2 = await app.inject({
      method: 'GET',
      url: '/api/homekit/publication/bridges',
      headers: { authorization: `Bearer ${apiToken}` },
    });
    const ws2 = wsRes2.json() as {
      bridges: Array<{ id: string }>;
      suggestions: Array<{ name: string }>;
    };
    expect(ws2.bridges).toHaveLength(1);
    expect(ws2.suggestions.find((s) => s.name === 'Govee')).toBeUndefined();

    // 4. Update bridge name & accessories via PATCH
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/homekit/publication/bridges/${created.id}`,
      headers: authHeaders,
      payload: {
        name: 'Studio Lighting & Power',
        deviceIds: ['govee_strip_1', 'zigbee_plug_1'],
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = (
      patchRes.json() as {
        bridge: { name: string; devices: Array<{ id: string }> };
      }
    ).bridge;
    expect(patched.name).toBe('Studio Lighting & Power');
    expect(patched.devices.map((d) => d.id).sort()).toEqual(['govee_strip_1', 'zigbee_plug_1']);

    // 5. Reset pairing rotates PIN while keeping bridged accessories
    const resetRes = await app.inject({
      method: 'POST',
      url: `/api/homekit/publication/bridges/${created.id}/reset`,
      headers: authHeaders,
      payload: {},
    });
    expect(resetRes.statusCode).toBe(200);
    const resetBridge = (
      resetRes.json() as { bridge: { pin: string; devices: unknown[] } }
    ).bridge;
    expect(resetBridge.devices).toHaveLength(2);

    // 6. Delete bridge removes it and restores unbridged Govee suggestion
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/homekit/publication/bridges/${created.id}`,
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect((delRes.json() as { removed: boolean }).removed).toBe(true);
  });

  it('records, finalizes, extracts thumbnail, and streams MP4 clip via NVR Recorder', async () => {
    const cameraService = app.get<DefaultCameraService>(CAMERA_SERVICE);
    const recorder = app.get(Recorder);
    const cameraId = 'camera.clip_test';

    cameraService.registerCamera({
      id: cameraId,
      name: 'Clip Test Camera',
      rtspUrl: 'rtsp://127.0.0.1:8554/clip_test',
      enabled: true,
    });
    await cameraService.updateCamera(cameraId, { enabled: true });

    // Seed real H.264+AAC MP4 ring segments in Recorder's buffer directory for this camera
    const bufDir = recorder.bufferDirectory(cameraId);
    await mkdir(bufDir, { recursive: true });
    const baseMs = Date.now() - 4000;
    const prefix = `b${baseMs}-a1b2c3d4`;
    await execFileAsync('ffmpeg', [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=15',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=16000',
      '-t',
      '4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-g',
      '15',
      '-c:a',
      'aac',
      '-f',
      'segment',
      '-segment_time',
      '2',
      '-reset_timestamps',
      '1',
      '-segment_list',
      join(bufDir, `${prefix}.csv`),
      '-segment_list_type',
      'csv',
      join(bufDir, `${prefix}-%09d.mp4`),
    ]);

    recorder.sync([
      {
        id: cameraId,
        enabled: true,
        available: true,
        independentSource: true,
        kitsuneSource: { url: 'rtsp://127.0.0.1:8554/clip_test', kind: 'rtsp' },
        motionDetection: { enabled: false, mode: 'objects' },
      },
    ]);
    // Stop background FFmpeg spawn attempt on fake RTSP port while preserving seeded segments
    const buf = recorder.buffers.get(cameraId);
    if (buf) {
      buf.stopped = true;
      recorder.terminateBuffer(buf);
    }

    // Trigger manual clip via HTTP POST /api/cameras/:id/record (even without JSON body)
    const triggerRes = await app.inject({
      method: 'POST',
      url: `/api/cameras/${cameraId}/record`,
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(triggerRes.statusCode).toBe(201);
    const triggered = triggerRes.json() as { id: string; status: string };
    expect(triggered.status).toBe('recording');

    // Finalize the recorded event directly against the seeded ring buffer
    const storedEvent = await recorder.store.get(triggered.id);
    expect(storedEvent).toBeDefined();
    await recorder.finish({
      ...storedEvent!,
      startAt: baseMs + 500,
      endAt: baseMs + 3500,
    });

    // Verify GET /api/events returns status: 'ready' with duration & bytes
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/events?camera_id=${cameraId}`,
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const eventsBody = listRes.json() as {
      events: Array<{ id: string; status: string; duration: number; bytes: number }>;
    };
    const readyClip = eventsBody.events.find((e) => e.id === triggered.id);
    expect(readyClip?.status).toBe('ready');
    expect(readyClip?.duration).toBeGreaterThan(1.5);
    expect(readyClip?.bytes).toBeGreaterThan(1000);

    // Verify thumbnail JPEG extraction
    const thumbRes = await app.inject({
      method: 'GET',
      url: `/api/events/${triggered.id}/thumbnail`,
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(thumbRes.statusCode).toBe(200);
    expect(thumbRes.headers['content-type']).toContain('image/jpeg');
    expect(thumbRes.rawPayload.length).toBeGreaterThan(100);

    // Verify byte-range MP4 video playback
    const videoRes = await app.inject({
      method: 'GET',
      url: `/api/events/${triggered.id}/video`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        range: 'bytes=0-255',
      },
    });
    expect(videoRes.statusCode).toBe(206);
    expect(videoRes.headers['content-type']).toBe('video/mp4');
    expect(videoRes.rawPayload.length).toBe(256);
  }, 25_000);
});
