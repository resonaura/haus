/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaRuntime } from '@haus/media';
import { createNestApp } from '../../src/nest.js';
import { RecordingStore } from '../../src/events/recording.store.js';
import { openCatalog, Transactions } from '../../src/storage/index.js';

async function generateTestMp4(outputPath: string): Promise<number> {
  const runtime = new MediaRuntime();
  const proc = runtime.spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=5:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outputPath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  await new Promise<void>((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg_exit_${code ?? 'null'}`)),
    );
  });
  return (await stat(outputPath)).size;
}

describe('Activity Intelligence HTTP API & exact frame extraction', () => {
  let tempDir: string | undefined;
  let app: INestApplication | undefined;

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it('serves Activity Intelligence HTTP endpoints, exact JPEG frames, and person enrollment', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'haus-activity-api-'));
    const media = join(tempDir, 'media');
    await mkdir(media);
    const apiToken = 'activity-intelligence-test-token';
    const headers = {
      authorization: `Bearer ${apiToken}`,
      'content-type': 'application/json',
    };

    const dbPath = join(tempDir, 'haus.sqlite');
    const source = await openCatalog(dbPath);
    const store = new RecordingStore(source, media, new Transactions(source));
    let eventId: string;
    try {
      const startAt = Date.now() - 15_000;
      const ev = await store.create('camera.porch', 'person', startAt, startAt + 2_000, 'motion', {
        kind: 'person',
        label: 'person',
        confidence: 0.92,
        trackId: 1,
        frameIndex: 5,
        frameWidth: 320,
        frameHeight: 180,
        box: [64, 18, 192, 162],
        normalizedBox: [0.2, 0.1, 0.6, 0.9],
        capturedAt: startAt + 500,
      });
      await store.extend(ev.id, 'package', startAt + 1_000, startAt + 2_000, 'motion', undefined, {
        kind: 'package',
        label: 'package',
        confidence: 0.83,
        trackId: 2,
        frameIndex: 8,
        frameWidth: 320,
        frameHeight: 180,
        box: [208, 117, 272, 162],
        normalizedBox: [0.65, 0.65, 0.85, 0.9],
        capturedAt: startAt + 1_000,
      });
      const bytes = await generateTestMp4(store.path(ev.id));
      await store.finish(ev.id, {
        status: 'ready',
        duration: 2,
        bytes,
        mediaStartAt: startAt,
      });
      eventId = ev.id;
    } finally {
      await store.close();
      await source.destroy();
    }

    app = await createNestApp({ dataDirectory: tempDir, apiToken, mediaDirectory: media });
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();

    expect((await fetch(`${base}/api/activity/people`)).status).toBe(401);
    expect((await fetch(`${base}/api/events/${eventId}/map`)).status).toBe(401);

    const capRes = await fetch(`${base}/api/activity/capabilities`, { headers });
    expect(capRes.status).toBe(200);
    const caps = (await capRes.json()) as Record<string, unknown>;
    expect(typeof caps.ortAvailable).toBe('boolean');
    expect(['heuristic', 'onnx', 'unavailable']).toContain(caps.objectBackend);
    expect(['appearance', 'sface', 'off']).toContain(caps.personBackend);

    const createRes = await fetch(`${base}/api/activity/people`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'Анна', notes: 'Owner' }),
    });
    expect(createRes.status).toBe(201);
    const createdPerson = (await createRes.json()) as { id: string; name: string };
    expect(createdPerson.name).toBe('Анна');

    const enrollRes = await fetch(`${base}/api/activity/people/${createdPerson.id}/samples`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventId, trackIndex: 1, tagTrack: true }),
    });
    expect(enrollRes.status).toBe(201);
    const enrolledSample = (await enrollRes.json()) as {
      id: string;
      model: string;
      dimensions: number;
    };
    expect(enrolledSample.dimensions).toBeGreaterThanOrEqual(64);

    const detailRes = await fetch(`${base}/api/events/${eventId}`, { headers });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      activitySummary?: { hasMap: boolean; trackCount: number; people: Array<{ personName: string }> };
    };
    expect(detail.activitySummary?.hasMap).toBe(true);
    expect(detail.activitySummary?.trackCount).toBe(2);
    expect(detail.activitySummary?.people[0]?.personName).toBe('Анна');

    const mapRes = await fetch(`${base}/api/events/${eventId}/map`, { headers });
    expect(mapRes.status).toBe(200);
    const mapBody = (await mapRes.json()) as {
      tracks: Array<{ trackIndex: number; personName?: string; kind: string }>;
      observations: unknown[];
    };
    expect(mapBody.tracks).toHaveLength(2);
    expect(mapBody.tracks.find((t) => t.trackIndex === 1)?.personName).toBe('Анна');
    expect(mapBody.tracks.find((t) => t.trackIndex === 2)?.kind).toBe('package');

    const frameRes = await fetch(
      `${base}/api/events/${eventId}/frame?offset_ms=500&width=320`,
      { headers: { authorization: `Bearer ${apiToken}` } },
    );
    expect(frameRes.status).toBe(200);
    expect(frameRes.headers.get('content-type')).toContain('image/jpeg');
    const jpeg = new Uint8Array(await frameRes.arrayBuffer());
    expect(jpeg.length).toBeGreaterThan(256);
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);

    const pkgList = (await (
      await fetch(`${base}/api/events?kind=package`, { headers })
    ).json()) as { items: Array<{ id: string }> };
    expect(pkgList.items.map((e) => e.id)).toEqual([eventId]);

    const personList = (await (
      await fetch(`${base}/api/events?person_id=${createdPerson.id}`, { headers })
    ).json()) as { items: Array<{ id: string }> };
    expect(personList.items.map((e) => e.id)).toEqual([eventId]);

    const camMapRes = await fetch(`${base}/api/cameras/camera.porch/activity-map`, { headers });
    expect(camMapRes.status).toBe(200);
    const camMap = (await camMapRes.json()) as { recentTracks: unknown[]; heatmap: unknown[] };
    expect(camMap.recentTracks.length).toBe(2);
    expect(camMap.heatmap.length).toBeGreaterThan(0);

    const patchRes = await fetch(`${base}/api/activity/people/${createdPerson.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: 'Анна К.' }),
    });
    expect(patchRes.status).toBe(200);
    expect(((await patchRes.json()) as { name: string }).name).toBe('Анна К.');

    const delSample = await fetch(
      `${base}/api/activity/people/${createdPerson.id}/samples/${enrolledSample.id}`,
      { method: 'DELETE', headers },
    );
    expect(delSample.status).toBe(200);

    const delPerson = await fetch(`${base}/api/activity/people/${createdPerson.id}`, {
      method: 'DELETE',
      headers,
    });
    expect(delPerson.status).toBe(200);
  }, 30_000);
});
