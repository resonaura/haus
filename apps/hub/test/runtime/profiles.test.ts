/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { createNestApp } from '../../src/nest.js';
import { Recorder } from '../../src/events/recorder/recorder.js';
import { CAMERA_SERVICE } from '../../src/camera/tokens.js';
import { KITSUNE_SERVICE } from '../../src/kitsune/kitsune.controller.js';
import { HUB_MEDIA_SERVICE } from '../../src/media/media.service.js';
import type { NvrOptions } from '../../src/nvr/transport/types.js';

/*
 * Phase 78 §9.1: disabling heavy domains must not break the base Hub, and a disabled domain
 * must not initialize its runtime. Each profile boots the executable composition.
 */

const token = 'runtime-profile-token';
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

interface Booted {
  base: string;
  headers: Record<string, string>;
  mounted(id: Parameters<INestApplication['get']>[0]): boolean;
  capability(id: string): Promise<{ state: string; reason?: string } | undefined>;
}

async function boot(profile: string): Promise<Booted> {
  vi.stubEnv('HAUS_MQTT_PORT', '0');
  vi.stubEnv('HAUS_MQTT_HOST', '127.0.0.1');
  root = await mkdtemp(join(tmpdir(), 'haus-profile-'));
  const created = await createNestApp({ dataDirectory: root, apiToken: token, profile });
  app = created;
  await created.listen(0, '127.0.0.1');
  const address = created.getHttpServer().address();
  if (!address || typeof address === 'string') throw Error('fixture_listener_unavailable');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Authorization: `Bearer ${token}` };
  return {
    base,
    headers,
    mounted: (id) => {
      try {
        return created.get(id, { strict: false }) !== undefined;
      } catch {
        return false;
      }
    },
    capability: async (id) => {
      const response = await fetch(`${base}/api/capabilities`, { headers });
      const manifest = (await response.json()) as {
        capabilities: { id: string; state: string; reason?: string }[];
      };
      return manifest.capabilities.find((entry) => entry.id === id);
    },
  };
}

describe('Hub runtime profiles (§9.1)', () => {
  it('boots the core profile without camera, recording, media or Kitsune runtimes', async () => {
    const hub = await boot('core');
    expect((await fetch(`${hub.base}/api/health`)).status).toBe(200);
    expect(hub.mounted(Recorder)).toBe(false);
    expect(hub.mounted(CAMERA_SERVICE)).toBe(false);
    expect(hub.mounted(HUB_MEDIA_SERVICE)).toBe(false);
    expect(hub.mounted(KITSUNE_SERVICE)).toBe(false);
    // The recording media directory is not created without the recording runtime.
    await expect(access(join(root, 'media'))).rejects.toThrow();
    expect(await hub.capability('camera.live')).toMatchObject({
      state: 'not-compiled',
      reason: 'profile',
    });
    expect(await hub.capability('hub.core')).toMatchObject({ state: 'available' });
    expect((await fetch(`${hub.base}/api/cameras`, { headers: hub.headers })).status).toBe(404);
    // Cluster membership is a feature: its API refuses with the capability error.
    const cluster = await fetch(`${hub.base}/api/cluster`, { headers: hub.headers });
    expect(cluster.status).toBe(409);
    expect(await cluster.json()).toMatchObject({
      error: 'capability_unavailable',
      missing: ['hub.cluster'],
    });
  }, 30_000);

  it('serves native providers without the camera domain in the smart-home profile', async () => {
    const hub = await boot('smart-home');
    expect(hub.mounted(Recorder)).toBe(false);
    expect(hub.mounted(CAMERA_SERVICE)).toBe(false);
    // Kitsune is a compatibility layer: the native smart-home profile does not mount it.
    expect(hub.mounted(KITSUNE_SERVICE)).toBe(false);
    const listed = await fetch(`${hub.base}/api/providers`, { headers: hub.headers });
    expect(listed.status).toBe(200);
    const preview = await fetch(`${hub.base}/api/providers/x`, { headers: hub.headers });
    expect(preview.status).toBe(409);
    expect(await hub.capability('device.commissioning')).toMatchObject({ state: 'available' });
    expect(await hub.capability('integration.kitsune.full')).toMatchObject({
      state: 'not-compiled',
      reason: 'profile',
    });
  }, 30_000);

  it('mounts the media domain alone in the media profile', async () => {
    const hub = await boot('media');
    expect(hub.mounted(HUB_MEDIA_SERVICE)).toBe(true);
    expect(hub.mounted(Recorder)).toBe(false);
    expect((await fetch(`${hub.base}/api/providers`, { headers: hub.headers })).status).toBe(404);
    expect(await hub.capability('camera.recording')).toMatchObject({ reason: 'profile' });
  }, 30_000);

  it('runs cameras and recording without media or AI in the nvr profile', async () => {
    const hub = await boot('nvr');
    expect(hub.mounted(Recorder)).toBe(true);
    expect(hub.mounted(CAMERA_SERVICE)).toBe(true);
    expect(hub.mounted(HUB_MEDIA_SERVICE)).toBe(false);
    expect((await fetch(`${hub.base}/api/cameras`, { headers: hub.headers })).status).toBe(200);
    expect(await hub.capability('camera.recording')).toMatchObject({ state: 'available' });
    expect(await hub.capability('camera.ai')).toMatchObject({ reason: 'profile' });
    const ai = await fetch(`${hub.base}/api/activity/people`, { headers: hub.headers });
    expect(ai.status).toBe(409);
  }, 30_000);

  it('refuses an NVR node role in a profile without the recording runtime', async () => {
    const unused = (): Promise<never> => Promise.reject(new Error('unused'));
    const nvr: NvrOptions = {
      key: 'profile-test-node-key',
      roles: ['nvr'],
      blobs: { status: unused, verify: unused, put: unused, info: unused, openRead: unused, remove: unused },
    };
    await expect(
      createNestApp({ dataDirectory: join(tmpdir(), 'haus-profile-unused'), profile: 'core', nvr }),
    ).rejects.toThrow('hub_profile_excludes_nvr');
  });
});
