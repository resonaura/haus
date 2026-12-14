/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { createNestApp } from '../../src/nest.js';
import {
  CAMERA_HOMEKIT,
  CAMERA_RECORDER,
  CAMERA_RECORDING_SYNC,
  CAMERA_SETTINGS_STORE,
} from '../../src/camera/ports.js';
import { CAMERA_SERVICE } from '../../src/camera/tokens.js';
import { HomeKitCameras } from '../../src/camera/homekit.js';
import { NativeCameraSources } from '../../src/camera/control/sources.js';
import { CLUSTER_PEER_TERMINAL, RECORDING_CLUSTER } from '../../src/cluster/ports.js';
import { RecordingOwner } from '../../src/events/owner.js';
import { Recorder } from '../../src/events/recorder/recorder.js';
import { RecordingStore } from '../../src/events/recording.store.js';
import { NATIVE_CAMERA_SOURCES } from '../../src/providers/ports.js';
import { HubTerminalService } from '../../src/servers/terminal/service.js';
import { BrandsService } from '../../src/brands/brands.service.js';
import { CommissioningService } from '../../src/commissioning/service.js';
import { HubIntegrationEntryService } from '../../src/commissioning/entries.js';
import { HubRepairsService } from '../../src/commissioning/repairs.js';
import { KITSUNE_SERVICE } from '../../src/kitsune/kitsune.controller.js';
import { HubMediaService } from '../../src/media/media.service.js';

/*
 * Phase 78 §9 replaced direct cross-domain class injection with ports owned by the consuming
 * domain. The consumers inject them optionally, so a missing binding would silently disable
 * persistence or recording: prove the executable composition binds every port to the same
 * instance the implementing domain owns.
 */

const token = 'domain-ports-composition-token';
let root = '';
let app: INestApplication | undefined;

afterEach(async () => {
  try {
    await app?.close();
  } finally {
    app = undefined;
    if (root) await rm(root, { recursive: true, force: true });
    root = '';
    vi.unstubAllEnvs();
  }
});

it('binds every cross-domain port to its implementation in the Hub composition', async () => {
  vi.stubEnv('HAUS_MQTT_PORT', '0');
  vi.stubEnv('HAUS_MQTT_HOST', '127.0.0.1');
  root = await mkdtemp(join(tmpdir(), 'haus-domain-ports-'));
  app = await createNestApp({ dataDirectory: root, apiToken: token });
  const get = (id: Parameters<INestApplication['get']>[0]): unknown =>
    app?.get(id, { strict: false });

  const store = get(RecordingStore);
  const recorder = get(Recorder);
  const homekit = get(HomeKitCameras);
  const owner = get(RecordingOwner);
  expect(store).toBeInstanceOf(RecordingStore);
  expect(recorder).toBeInstanceOf(Recorder);
  expect(homekit).toBeInstanceOf(HomeKitCameras);
  expect(owner).toBeInstanceOf(RecordingOwner);
  expect(get(CAMERA_SETTINGS_STORE)).toBe(store);
  expect(get(CAMERA_RECORDER)).toBe(recorder);
  expect(get(CAMERA_HOMEKIT)).toBe(homekit);
  expect(get(CAMERA_RECORDING_SYNC)).toBe(owner);

  // The camera service must receive them, not fall back to its in-memory overrides.
  const cameras = get(CAMERA_SERVICE);
  expect(Reflect.get(Object(cameras), 'store')).toBe(store);
  expect(Reflect.get(Object(cameras), 'recorder')).toBe(recorder);
  expect(Reflect.get(Object(cameras), 'homekit')).toBe(homekit);
  expect(Reflect.get(Object(cameras), 'recordingOwner')).toBe(owner);

  expect(get(NATIVE_CAMERA_SOURCES)).toBe(get(NativeCameraSources));
  expect(get(CLUSTER_PEER_TERMINAL)).toBe(get(HubTerminalService));
  expect(get(RECORDING_CLUSTER)).toBeDefined();

  // Commissioning is composed per profile: one instance shared by brands and media, with
  // Kitsune diagnostics wired in the full profile.
  const commissioning = app.get(CommissioningService, { strict: false, each: true });
  expect(commissioning).toHaveLength(1);
  expect(Reflect.get(Object(get(BrandsService)), 'commissioning')).toBe(commissioning[0]);
  expect(Reflect.get(Object(get(HubMediaService)), 'commissioning')).toBe(commissioning[0]);
  const kitsune = get(KITSUNE_SERVICE);
  expect(kitsune).toBeDefined();
  expect(Reflect.get(Object(get(HubIntegrationEntryService)), 'kitsune')).toBe(kitsune);
  expect(Reflect.get(Object(get(HubRepairsService)), 'kitsune')).toBe(kitsune);

  // The camera reconnect route moved to the camera domain and is mounted by the root.
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  if (!address || typeof address === 'string') throw Error('fixture_listener_unavailable');
  const reconnect = await fetch(`http://127.0.0.1:${address.port}/api/cameras/x/reconnect`, {
    method: 'POST',
  });
  expect(reconnect.status).toBe(401);
}, 30_000);
