/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import {
  parseSyncChangesResponse,
  parseSyncSnapshotPage,
  type SyncChangesPage,
} from '@haus/core/sync';
import { createNestApp } from '../../src/nest.js';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../../src/home/home.service.js';
import { LIVE_SERVICE } from '../../src/live/tokens.js';
import type { LiveService } from '../../src/live/types.js';

/*
 * Phase 78 §25.2: the Hub serves the Haus Sync Protocol behind the same authentication as the
 * REST API, with the same record values, so syncing exposes nothing the API does not.
 */

const token = 'sync-http-token';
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

async function boot() {
  vi.stubEnv('HAUS_MQTT_PORT', '0');
  vi.stubEnv('HAUS_MQTT_HOST', '127.0.0.1');
  root = await mkdtemp(join(tmpdir(), 'haus-sync-http-'));
  const created = await createNestApp({ dataDirectory: root, apiToken: token, profile: 'core' });
  app = created;
  await created.listen(0, '127.0.0.1');
  const address = created.getHttpServer().address();
  if (!address || typeof address === 'string') throw Error('fixture_listener_unavailable');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const get = async (path: string): Promise<unknown> => {
    const response = await fetch(`${base}${path}`, { headers });
    expect(response.status, path).toBe(200);
    return response.json();
  };
  const home = created.get<StandaloneHomeService>(STANDALONE_HOME_SERVICE, { strict: false });
  const live = created.get<LiveService>(LIVE_SERVICE, { strict: false });
  return { base, headers, get, home, live };
}

describe('Hub sync endpoints (Phase 78 §25.2)', () => {
  it('serves config snapshots and changes with the values the REST API returns', async () => {
    const hub = await boot();
    const publish = vi.spyOn(hub.live, 'publish');
    const created = await fetch(`${hub.base}/api/rooms`, {
      method: 'POST',
      headers: hub.headers,
      body: JSON.stringify({ id: 'office', name: 'Office' }),
    });
    expect(created.status).toBe(201);

    const bootstrap = parseSyncChangesResponse(await hub.get('/api/sync/changes?stream=config'));
    expect(bootstrap).toMatchObject({ status: 'resync_required', reason: 'cursor_missing' });
    const snapshot = parseSyncSnapshotPage(await hub.get('/api/sync/snapshot?stream=config&kinds=room'));
    if (!snapshot) throw Error('invalid snapshot');
    const rest = (await hub.get('/api/rooms')) as { rooms: Array<{ id: string }> };
    expect(snapshot.records.map((record) => record.value)).toEqual(
      rest.rooms.filter((room) => snapshot.records.some((record) => record.id === `room:${room.id}`)),
    );
    expect(snapshot.records.map((record) => record.id)).toContain('room:office');
    // The commit is announced on the live socket, so clients fetch instead of polling (§26.1).
    await vi.waitFor(() => {
      const notice = publish.mock.calls.find(([topic]) => topic === 'sync')?.[1];
      expect(notice?.syncHeads?.find((head) => head.stream === 'config')?.head).toBeGreaterThan(0);
    });

    const renamed = await fetch(`${hub.base}/api/rooms/office`, {
      method: 'PATCH',
      headers: hub.headers,
      body: JSON.stringify({ name: 'Study' }),
    });
    expect(renamed.status).toBe(200);
    await vi.waitFor(async () => {
      const page = parseSyncChangesResponse(
        await hub.get(`/api/sync/changes?stream=config&cursor=${encodeURIComponent(snapshot.cursor)}`),
      ) as SyncChangesPage;
      expect(page.changes.map((change) => [change.id, change.op])).toEqual([['room:office', 'upsert']]);
      const study = ((await hub.get('/api/rooms/office')) as { room: unknown }).room;
      expect(page.changes[0]?.value).toEqual(study);
    });

    const heads = (await hub.get('/api/sync/heads')) as { streams: Array<{ stream: string }> };
    expect(heads.streams.map((head) => head.stream)).toEqual(['config', 'state', 'history']);
  });

  it('serves the live-state stream with full endpoint state', async () => {
    const hub = await boot();
    hub.home.registerDevice({
      id: 'lamp',
      source: { instanceId: 'test', externalId: 'lamp' },
      name: 'Lamp',
      category: 'lighting',
      connectivity: { protocol: 'virtual' },
      availability: 'online',
      endpoints: [
        {
          id: 'lamp-1',
          name: 'Lamp',
          capabilities: [{ id: 'on_off', kind: 'switch', readable: true, operations: ['set'] }],
          readings: {},
        },
      ],
    });
    await hub.home.updateEndpointState('lamp-1', { on_off: true, brightness: 10 });
    const snapshot = parseSyncSnapshotPage(await hub.get('/api/sync/snapshot?stream=state'));
    if (!snapshot) throw Error('invalid snapshot');
    expect(snapshot.records.find((record) => record.id === 'lamp-1')?.value).toMatchObject({
      state: { on_off: true, brightness: 10 },
    });
    await hub.home.updateEndpointState('lamp-1', { brightness: 60 });
    const page = parseSyncChangesResponse(
      await hub.get(`/api/sync/changes?stream=state&cursor=${encodeURIComponent(snapshot.cursor)}`),
    );
    expect(page?.status).toBe('ok');
    if (page?.status !== 'ok') return;
    expect(page.changes).toHaveLength(1);
    expect(page.changes[0]).toMatchObject({
      id: 'lamp-1',
      op: 'upsert',
      value: { state: { on_off: true, brightness: 60 } },
    });
  });

  it('refuses unauthenticated, malformed and unserved requests', async () => {
    const hub = await boot();
    expect((await fetch(`${hub.base}/api/sync/changes?stream=config`)).status).toBe(401);
    const bad = await fetch(`${hub.base}/api/sync/changes?stream=config&limit=0`, {
      headers: hub.headers,
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'invalid_sync_query', field: 'limit' });
    const unknown = await fetch(`${hub.base}/api/sync/changes?stream=nope`, { headers: hub.headers });
    expect(unknown.status).toBe(400);
    const history = parseSyncChangesResponse(await hub.get('/api/sync/changes?stream=history'));
    expect(history).toMatchObject({ status: 'resync_required', stream: 'history', reason: 'cursor_missing' });
    const badAck = await fetch(`${hub.base}/api/sync/ack`, {
      method: 'POST',
      headers: hub.headers,
      body: JSON.stringify({ stream: 'history' }),
    });
    expect(badAck.status).toBe(400);
    const histSnap = parseSyncSnapshotPage(await hub.get('/api/sync/snapshot?stream=history'));
    expect(histSnap?.stream).toBe('history');
    if (histSnap) {
      const okAck = await fetch(`${hub.base}/api/sync/ack`, {
        method: 'POST',
        headers: hub.headers,
        body: JSON.stringify({
          stream: 'history',
          cursor: histSnap.cursor,
          providerId: 'air-storage-1',
          generation: 1,
        }),
      });
      expect(okAck.status).toBe(201);
    }
  });
});
