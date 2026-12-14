/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HUB_ROUTES, hubRoutePath, type HubRouteName } from '@haus/core/hub';
import { createNestApp } from '../../src/nest.js';

describe('shared Hub route table (Phase 78 contract drift)', () => {
  let app: INestApplication;
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'haus-routes-'));
    app = await createNestApp({ dataDirectory: dir });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('registers every route clients call', () => {
    const fastify = app.getHttpAdapter().getInstance() as FastifyInstance;
    const missing = (Object.keys(HUB_ROUTES) as HubRouteName[]).filter((name) => {
      const route = HUB_ROUTES[name];
      return !fastify.hasRoute({ method: route.method as HTTPMethods, url: route.path });
    });
    expect(missing).toEqual([]);
    // The table would have caught the mobile scene drift: the Hub never served `/apply`.
    expect(fastify.hasRoute({ method: 'POST', url: '/api/scenes/:id/apply' })).toBe(false);
  });

  it('fills and encodes template parameters', () => {
    expect(hubRoutePath('sceneActivate', { id: 'scene one' })).toBe(
      '/api/scenes/scene%20one/activate',
    );
    expect(hubRoutePath('credentialsWifiDelete', { ssid: 'a/b' })).toBe(
      '/api/commissioning/credentials/wifi/a%2Fb',
    );
    expect(() => hubRoutePath('deviceCommand')).toThrow('missing route parameter id');
  });
});
