/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiscoveredCandidate } from '@haus/core';
import { createNestApp } from '../../src/nest.js';
import { cameraDiscoveryRefusal } from '../../src/commissioning/admission.js';

const TOKEN = 'camera-admission-token-0123456789';
const saved = { media: process.env.HAUS_HUB_MEDIA, flow: process.env.HAUS_DISABLE_HA_FLOW };

describe('camera admission on a Hub without camera resources (Phase 78 §51)', () => {
  let app: INestApplication;
  let dir: string;
  let base: string;
  const auth = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

  beforeAll(async () => {
    process.env.HAUS_HUB_MEDIA = '0';
    process.env.HAUS_DISABLE_HA_FLOW = '1';
    dir = await mkdtemp(join(tmpdir(), 'haus-camera-admission-'));
    app = await createNestApp({ dataDirectory: dir, apiToken: TOKEN });
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
    for (const [key, value] of [
      ['HAUS_HUB_MEDIA', saved.media],
      ['HAUS_DISABLE_HA_FLOW', saved.flow],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const announce = async (details: Record<string, string>, mac: string, host: string) => {
    const response = await fetch(`${base}/api/commissioning/discoveries/announcements`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ protocol: 'zeroconf', host, port: 8080, mac, details }),
    });
    expect(response.status).toBeLessThan(300);
    return (await response.json()) as DiscoveredCandidate;
  };

  it('marks camera advertisements refused and refuses flows for them with a typed 409', async () => {
    const camera = await announce({ serviceType: '_hap._tcp.local.', ci: '17' }, '02:00:00:00:00:11', '192.0.2.11');
    expect(camera.admission).toEqual({
      status: 'refused',
      reason: 'camera_workload_unsupported',
      signals: ['homekit-category'],
    });
    const flow = await fetch(`${base}/api/commissioning/flows`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ domain: 'homekit_controller', candidateId: camera.id }),
    });
    expect(flow.status).toBe(409);
    expect(await flow.json()).toMatchObject({
      error: 'camera_workload_unsupported',
      signals: ['homekit-category'],
    });
  });

  it('keeps a refusal when the same device later advertises different metadata', async () => {
    const mac = '02:00:00:00:00:12';
    await announce({ serviceType: '_hap._tcp.local.', ci: '18' }, mac, '192.0.2.12');
    const renamed = await announce({ serviceType: '_hap._tcp.local.', ci: '5' }, mac, '192.0.2.12');
    expect(renamed.admission?.status).toBe('refused');
  });

  it('admits devices that are not cameras', async () => {
    const light = await announce({ serviceType: '_hap._tcp.local.', ci: '5' }, '02:00:00:00:00:13', '192.0.2.13');
    expect(light.admission).toBeUndefined();
  });
});

describe('cameraDiscoveryRefusal', () => {
  it('admits everything when no capability manifest is mounted', () => {
    expect(cameraDiscoveryRefusal(undefined, { details: { serviceType: '_rtsp._tcp' } })).toBe(
      undefined,
    );
  });
});
