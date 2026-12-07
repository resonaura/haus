/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import type { HomeAssistantConnection } from '@haus/ha/native/connection';
import { HausHelper, validateHelperRequest } from '../src/helper.js';

it('shares clip preparation across the timeline and parallel NVR media reads', async () => {
  const { createServer } = await import('node:http');
  let prepared = false,
    preparations = 0,
    prematureGrant = false;
  let base = '';
  const server = createServer((request, response) => {
    if (request.url?.endsWith('/prepare')) {
      preparations++;
      expect(request.headers['x-haus-async-prepare']).toBe('1');
      if (preparations < 3) {
        response
          .writeHead(202, { 'Content-Type': 'application/json' })
          .end('{"status":"preparing"}');
        return;
      }
      setTimeout(() => {
        prepared = true;
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      }, 20);
    } else if (request.url?.endsWith('/source')) {
      prematureGrant ||= !prepared;
      const expiresAt = Date.now() + 60000;
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          source: {
            url: `${base}/media/${'a'.repeat(64)}?expires=${expiresAt}&nonce=${'b'.repeat(32)}&signature=${'c'.repeat(64)}`,
            expiresAt,
          },
        }),
      );
    } else
      response
        .writeHead(200, { 'Content-Type': 'video/mp4' })
        .end(prepared ? 'compatible-video' : 'legacy-video');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture did not bind');
  base = `http://127.0.0.1:${address.port}`;
  const helper = new HausHelper({
    request: async () => ({ addons: [{ slug: 'haus-helper', state: 'started' }] }),
    addonSurface: async () => ({ url: base + '/' }),
  } as unknown as HomeAssistantConnection);
  try {
    const id = '00000000-0000-0000-0000-000000000001';
    const url = 'haus-media://recordings/00000000-0000-0000-0000-000000000001/video?format=1';
    const [preparedEvent, ...replies] = await Promise.all([
      helper.request({ method: 'GET', path: `/api/events/${id}/prepare` }),
      helper.media(url, null),
      helper.media(url, 'bytes=0-15'),
    ]);
    expect(preparedEvent).toEqual({});
    expect(await Promise.all(replies.map((response) => response.text()))).toEqual([
      'compatible-video',
      'compatible-video',
    ]);
    expect(preparations).toBe(3);
    expect(prematureGrant).toBe(false);
  } finally {
    helper.clear();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('serves policy-verified original recordings without waiting for preparation', async () => {
  const { createServer } = await import('node:http');
  const requests: string[] = [];
  let base = '';
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(200, { 'Content-Type': 'video/mp4' }).end('verified-original');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture did not bind');
  base = `http://127.0.0.1:${address.port}`;
  const helper = new HausHelper({
    request: async () => ({ addons: [{ slug: 'haus-helper', state: 'started' }] }),
    addonSurface: async () => ({ url: base + '/' }),
  } as unknown as HomeAssistantConnection);
  try {
    const id = '00000000-0000-0000-0000-000000000002';
    const response = await helper.media(
      `haus-media://recordings/${id}/video?format=1&original=1`,
      'bytes=0-7',
    );
    expect(await response.text()).toBe('verified-original');
    expect(requests).toEqual([`/api/events/${id}/original`]);
    await expect(
      helper.media(`haus-media://recordings/${id}/video?original=1`, null),
    ).rejects.toThrow('Invalid recording address.');
  } finally {
    helper.clear();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it('repairs decoder failures once and discards the original media grant before reloading', async () => {
  const id = '00000000-0000-0000-0000-000000000001';
  let repaired = false,
    repairs = 0,
    prepares = 0,
    grants = 0;
  const server = createServer((req, res) => {
    if (req.url?.endsWith('/repair')) {
      expect(req.method).toBe('POST');
      repairs++;
      setTimeout(() => {
        repaired = true;
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ id, repaired }));
      }, 25);
    } else if (req.url?.endsWith('/prepare')) {
      prepares++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
    } else if (req.url?.endsWith('/source')) {
      grants++;
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    } else res.writeHead(200).end(repaired ? 'repaired-video' : 'original-video');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const helper = new HausHelper({
    request: async () => ({ addons: [{ slug: 'haus-helper', state: 'started' }] }),
    addonSurface: async () => ({ url: `http://127.0.0.1:${address.port}/` }),
  } as unknown as HomeAssistantConnection);
  const url = `haus-media://recordings/${id}/video?format=1`;
  try {
    expect(await (await helper.media(url, null)).text()).toBe('original-video');
    const request = { method: 'POST', path: `/api/events/${id}/repair`, data: {} };
    const [first, second, media] = await Promise.all([
      helper.request(request),
      helper.request(request),
      helper.media(url, null),
    ]);
    expect(first).toEqual({ id, repaired: true });
    expect(second).toEqual(first);
    expect(await media.text()).toBe('repaired-video');
    expect({ repairs, prepares, grants }).toEqual({ repairs: 1, prepares: 1, grants: 2 });
    for (const data of [undefined, { force: true }, { source: 'other' }])
      expect(() => validateHelperRequest({ ...request, data })).toThrow();
  } finally {
    helper.clear();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
