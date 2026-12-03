/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Test } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CameraReconnectController } from '../../../src/providers/camera/reconnect.js';
import { AuthGuard } from '../../../src/auth/auth.guard.js';
import { HUB_AUTH_SERVICE } from '../../../src/auth/tokens.js';
import { CAMERA_SERVICE } from '../../../src/camera/tokens.js';
import { NativeCameraSources } from '../../../src/camera/control/sources.js';
import { NativeProviders } from '../../../src/providers/native.js';
import { NativeGraph } from '../../../src/providers/graph/service.js';
import {
  PROVIDERS_SERVICE,
  ProvidersController,
} from '../../../src/providers/providers.controller.js';
import { ValidationPipe } from '@nestjs/common';
import { createHubFastifyAdapter, configureHubFastifyParsers } from '../../../src/http/fastify.js';

let app: NestFastifyApplication, origin: string;
const loginState = vi.fn(async () => ({ loggedIn: false, region: 'us', regions: [] }));
const start = vi.fn(async () => ({ token: 'private-fixture', qrPayload: 'fixture-payload' }));
const refresh = vi.fn(async () => ({})),
  sync = vi.fn(async () => {});
beforeAll(async () => {
  const module = await Test.createTestingModule({
    controllers: [CameraReconnectController, ProvidersController],
    providers: [
      AuthGuard,
      {
        provide: HUB_AUTH_SERVICE,
        useValue: {
          authenticate: async (token: string) =>
            ['admin', 'member'].includes(token) ? { clientRole: token } : null,
        },
      },
      {
        provide: CAMERA_SERVICE,
        useValue: {
          listCameras: async () => [
            { id: 'camera.front', name: 'Front', available: false, aliases: ['camera.old'] },
            { id: 'camera.other', name: 'Other' },
          ],
        },
      },
      {
        provide: NativeCameraSources,
        useValue: {
          rows: () => [{ bridgeId: 'bound-bridge', value: { cameraId: 'camera.front' } }],
        },
      },
      {
        provide: NativeProviders,
        useValue: {
          connections: () => [{ id: 'bound-bridge', connection: { provider: 'tuya' } }],
          refresh,
        },
      },
      { provide: NativeGraph, useValue: { sync } },
      {
        provide: PROVIDERS_SERVICE,
        useValue: {
          loginState,
          loginQrStart: start,
          loginQrPoll: async () => ({ loggedIn: true }),
        },
      },
    ],
  }).compile();
  app = module.createNestApplication<NestFastifyApplication>(createHubFastifyAdapter(), {
    bodyParser: false,
  });
  configureHubFastifyParsers(app);
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
});
afterAll(async () => {
  await app?.close();
});
async function request(id: string, body?: unknown, role = 'admin') {
  return fetch(`${origin}/api/cameras/${id}/reconnect`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${role}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
it('authenticates reads and exposes capabilities without account credentials', async () => {
  expect((await request('camera.front', undefined, 'bad')).status).toBe(401);
  const response = await request('camera.old', undefined, 'member');
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({
    cameraId: 'camera.front',
    name: 'Front',
    available: false,
    options: ['retry', 'qr'],
    provider: 'tuya',
  });
});
it('requires an administrator for every QR operation', async () => {
  for (const body of [
    { action: 'qr-state' },
    { action: 'qr-start', region: 'us' },
    { action: 'qr-poll', token: 'fixture' },
  ])
    expect((await request('camera.front', body, 'member')).status).toBe(403);
  expect(loginState).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});
it('resolves an alias to its bound bridge and rejects arbitrary bridge redirection', async () => {
  expect((await request('camera.old', { action: 'qr-state' })).status).toBe(200);
  expect(loginState).toHaveBeenCalledExactlyOnceWith('bound-bridge');
  expect(
    (await request('camera.front', { action: 'qr-start', region: 'us', bridgeId: 'other' })).status,
  ).toBe(400);
  expect((await request('camera.missing', { action: 'qr-start' })).status).toBe(404);
  expect((await request('camera.other', { action: 'qr-start' })).status).toBe(400);
  expect(start).not.toHaveBeenCalled();
});
it('refreshes the existing source and graph without creating another owner', async () => {
  expect((await request('camera.front', { action: 'retry' }, 'member')).status).toBe(200);
  expect(refresh).toHaveBeenCalledExactlyOnceWith('bound-bridge');
  expect(sync).toHaveBeenCalledExactlyOnceWith('bound-bridge');
});
it('rejects malformed tokens and sanitizes provider failures', async () => {
  expect(
    (await request('camera.front', { action: 'qr-poll', token: 'x'.repeat(513) })).status,
  ).toBe(400);
  start.mockRejectedValueOnce(Error('rtsp://private:secret@fixture.invalid/source'));
  const response = await request('camera.front', { action: 'qr-start' });
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: 'camera_reconnect_unavailable' });
});

it('enforces the same administrator boundary on legacy QR routes', async () => {
  for (const [path, method] of [
    ['login-state', 'GET'],
    ['login/qr', 'POST'],
    ['login/qr/poll?token=fixture', 'GET'],
  ]) {
    const response = await fetch(`${origin}/api/providers/bound-bridge/${path}`, {
      method,
      headers: { authorization: 'Bearer member', 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'administrator_required' });
  }
  const response = await fetch(`${origin}/api/providers/bound-bridge/login-state`, {
    headers: { authorization: 'Bearer admin' },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
});
