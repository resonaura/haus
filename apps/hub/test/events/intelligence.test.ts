/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Motion, motionSettings } from '../../src/camera/motion/index.js';
import { RecordingStore } from '../../src/events/recording.store.js';
import { openRecordingSource } from '../../src/events/recording.source.js';
import { openCatalog, Transactions } from '../../src/storage/index.js';

function normalizedVector(seed: number, dimensions = 64): number[] {
  const vec = Array.from({ length: dimensions }, (_, i) => Math.sin((i + 1) * seed) + 0.25);
  const norm = Math.hypot(...vec) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

describe('Activity Intelligence persistence, legacy migration, and motion pipeline', () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it('preserves all pre-upgrade legacy SQLite records untouched while adding intelligence tables', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'haus-activity-legacy-'));
    const database = join(tempDir, 'events.sqlite');
    const media = join(tempDir, 'media');
    await mkdir(media);

    const legacy = new DatabaseSync(database);
    legacy.exec(`
      CREATE TABLE settings (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE events (
        id TEXT PRIMARY KEY, camera_id TEXT NOT NULL, start_at INTEGER NOT NULL,
        end_at INTEGER NOT NULL, status TEXT NOT NULL, kinds TEXT NOT NULL,
        detections TEXT NOT NULL, duration REAL DEFAULT 0, bytes INTEGER DEFAULT 0, error TEXT
      );
      CREATE TABLE camera_availability (
        camera_id TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
        state TEXT NOT NULL, PRIMARY KEY(camera_id,start_at)
      );
      CREATE TABLE event_archive (
        event_id TEXT NOT NULL, variant TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL,
        version INTEGER NOT NULL, PRIMARY KEY(event_id,variant)
      );
      CREATE TABLE event_archive_locations (
        event_id TEXT NOT NULL, variant TEXT NOT NULL, node_id TEXT NOT NULL,
        digest TEXT NOT NULL, bytes INTEGER NOT NULL, version INTEGER NOT NULL,
        verified_at INTEGER NOT NULL, PRIMARY KEY(event_id,variant,node_id)
      );
      CREATE TABLE event_archive_state (id INTEGER PRIMARY KEY CHECK(id=1), generation INTEGER NOT NULL);
      INSERT INTO event_archive_state VALUES (1, 14);
      INSERT INTO settings VALUES ('camera.porch', '{"enabled":true,"motionDetection":{"enabled":true,"mode":"objects"}}');
      INSERT INTO events VALUES (
        'legacy-motion-1','camera.porch',10000,19000,'ready','["motion","person"]',
        '[{"kind":"motion","at":10000},{"kind":"person","at":12500}]',9,4096,NULL
      );
      INSERT INTO events VALUES (
        'legacy-pet-2','camera.yard',20000,26000,'ready','["pet"]',
        '[{"kind":"pet","at":20500,"source":"binary_sensor.yard_pet"}]',6,2048,NULL
      );
      INSERT INTO camera_availability VALUES ('camera.porch',1000,30000,'online');
      INSERT INTO event_archive VALUES ('legacy-motion-1','original','sha-legacy-1',4096,1);
      INSERT INTO event_archive_locations VALUES ('legacy-motion-1','original','hub-a','sha-legacy-1',4096,1,19500);
      PRAGMA user_version=2;
    `);
    legacy.close();

    const source = await openRecordingSource(database);
    const store = new RecordingStore(source, media, new Transactions(source));
    try {
      const ev1 = await store.get('legacy-motion-1');
      const ev2 = await store.get('legacy-pet-2');
      expect(ev1).toMatchObject({
        id: 'legacy-motion-1',
        cameraId: 'camera.porch',
        startAt: 10000,
        endAt: 19000,
        status: 'ready',
        kinds: ['motion', 'person'],
        duration: 9,
        bytes: 4096,
      });
      expect(ev2).toMatchObject({
        id: 'legacy-pet-2',
        cameraId: 'camera.yard',
        kinds: ['pet'],
        bytes: 2048,
      });
      expect((await store.overrides())['camera.porch']).toMatchObject({
        enabled: true,
        motionDetection: { enabled: true, mode: 'objects' },
      });
      expect(await store.archiveGeneration()).toBe(14);
      expect((await store.list({ kind: 'animal' })).events.map((e) => e.id)).toEqual([
        'legacy-pet-2',
      ]);

      const tables = (
        (await source.query(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
        )) as Array<{ name: string }>
      ).map((row) => row.name);
      for (const table of [
        'activity_known_people',
        'activity_person_samples',
        'event_activity_tracks',
        'event_activity_observations',
        'camera_activity_heatmap',
      ]) {
        expect(tables).toContain(table);
      }
    } finally {
      await store.close();
      await source.destroy();
    }

    // Reopening must be idempotent and keep legacy rows byte-identical.
    const reopened = await openRecordingSource(database);
    const store2 = new RecordingStore(reopened, media, new Transactions(reopened));
    try {
      expect((await store2.get('legacy-motion-1'))?.bytes).toBe(4096);
      expect((await store2.get('legacy-pet-2'))?.kinds).toEqual(['pet']);
    } finally {
      await store2.close();
      await reopened.destroy();
    }
  });

  it('persists spatial tracks, exact frame boxes, Pi dedup, heatmap, mediaStartAt alignment, and cascade delete', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'haus-activity-map-'));
    const database = join(tempDir, 'catalog.sqlite');
    const media = join(tempDir, 'media');
    await mkdir(media);
    const source = await openCatalog(database);
    const store = new RecordingStore(source, media, new Transactions(source));

    try {
      const person = await store.intelligence.people.create({
        name: 'Анна',
        notes: 'Family member',
        samples: [{ model: 'appearance-v1', embedding: normalizedVector(1.3) }],
      });
      expect(person.sampleCount).toBe(1);

      const t0 = 100_000;
      const ev = await store.create('camera.porch', 'person', t0, t0 + 10_000, 'motion', {
        kind: 'person',
        label: 'person',
        confidence: 0.84,
        trackId: 1,
        frameIndex: 10,
        frameWidth: 320,
        frameHeight: 180,
        box: [32, 18, 96, 162],
        normalizedBox: [0.1, 0.1, 0.3, 0.9],
        personId: person.id,
        personName: person.name,
        personScore: 0.89,
        capturedAt: t0,
      });

      // Same stationary box 500ms later (IoU > 0.94, < 2s) should be deduplicated for Pi SD health.
      await store.intelligence.recordObservations(ev.id, 'camera.porch', t0, [
        {
          kind: 'person',
          label: 'person',
          confidence: 0.85,
          trackId: 1,
          frameIndex: 11,
          frameWidth: 320,
          frameHeight: 180,
          box: [32, 18, 96, 162],
          normalizedBox: [0.1, 0.1, 0.3, 0.9],
          personId: person.id,
          personName: person.name,
          personScore: 0.89,
          capturedAt: t0 + 500,
        },
      ]);

      // Moved right with higher confidence on frame 15 -> must persist and become bestFrameIndex.
      await store.intelligence.recordObservations(ev.id, 'camera.porch', t0, [
        {
          kind: 'person',
          label: 'person',
          confidence: 0.95,
          trackId: 1,
          frameIndex: 15,
          frameWidth: 320,
          frameHeight: 180,
          box: [128, 18, 224, 162],
          normalizedBox: [0.4, 0.1, 0.7, 0.9],
          personId: person.id,
          personName: person.name,
          personScore: 0.93,
          capturedAt: t0 + 2_500,
        },
      ]);

      // Extend same event with animal (dog), vehicle (car), and package.
      await store.extend(ev.id, 'pet', t0 + 3_000, t0 + 12_000, 'motion', undefined, {
        kind: 'pet',
        label: 'dog',
        confidence: 0.81,
        trackId: 2,
        frameIndex: 18,
        frameWidth: 320,
        frameHeight: 180,
        box: [16, 108, 96, 168],
        normalizedBox: [0.05, 0.6, 0.3, 0.9333],
        capturedAt: t0 + 3_000,
      });
      await store.extend(ev.id, 'vehicle', t0 + 4_000, t0 + 13_000, 'motion', undefined, {
        kind: 'vehicle',
        label: 'car',
        confidence: 0.88,
        trackId: 3,
        frameIndex: 21,
        frameWidth: 320,
        frameHeight: 180,
        box: [192, 36, 304, 126],
        normalizedBox: [0.6, 0.2, 0.95, 0.7],
        capturedAt: t0 + 4_000,
      });
      await store.extend(ev.id, 'package', t0 + 5_000, t0 + 14_000, 'motion', undefined, {
        kind: 'package',
        label: 'package',
        confidence: 0.79,
        trackId: 4,
        frameIndex: 26,
        frameWidth: 320,
        frameHeight: 180,
        box: [224, 126, 272, 162],
        normalizedBox: [0.7, 0.7, 0.85, 0.9],
        capturedAt: t0 + 5_000,
      });

      // Finalize recording with 2s pre-roll (mediaStartAt = t0 - 2000).
      await store.finish(ev.id, {
        status: 'ready',
        duration: 16,
        bytes: 1024,
        mediaStartAt: t0 - 2_000,
      });

      const map = await store.intelligence.getEventMap(ev.id);
      expect(map).toBeDefined();
      expect(map!.tracks).toHaveLength(4);
      const annaTrack = map!.tracks.find((t) => t.trackIndex === 1)!;
      expect(annaTrack).toMatchObject({
        kind: 'person',
        personId: person.id,
        personName: 'Анна',
        bestFrameIndex: 15,
        bestFrameOffsetMs: 4_500, // (t0 + 2500) - (t0 - 2000)
        bestPixelBox: [128, 18, 224, 162],
      });
      expect(annaTrack.bestBox[0]).toBeCloseTo(0.4, 3);
      expect(annaTrack.path).toHaveLength(2);
      // Stationary frame 11 was deduplicated -> 2 person + 1 dog + 1 car + 1 package = 5 observations.
      expect(map!.observations).toHaveLength(5);
      expect(map!.observations.find((o) => o.frameIndex === 10)?.frameOffsetMs).toBe(2_000);
      expect(map!.observations.find((o) => o.frameIndex === 26)?.kind).toBe('package');

      // Filters work across kinds, animal alias, and recognized personId.
      expect((await store.list({ kind: 'package' })).events.map((e) => e.id)).toEqual([ev.id]);
      expect((await store.list({ kind: 'animal' })).events.map((e) => e.id)).toEqual([ev.id]);
      expect((await store.list({ personId: person.id })).events.map((e) => e.id)).toEqual([ev.id]);

      const camMap = await store.intelligence.getCameraActivityMap('camera.porch', {
        personId: person.id,
      });
      expect(camMap.recentTracks).toHaveLength(1);
      expect(camMap.recentTracks[0]?.personName).toBe('Анна');
      expect(camMap.heatmap.length).toBeGreaterThan(0);

      const refreshedPerson = await store.intelligence.people.get(person.id);
      expect(refreshedPerson?.seenCount).toBeGreaterThan(0);
      expect(refreshedPerson?.lastCameraId).toBe('camera.porch');

      // Sibling event survives cascade deletion of `ev`.
      const sibling = await store.create('camera.porch', 'motion', t0 + 30_000, t0 + 35_000);
      await store.deleteEvent(ev.id);
      expect(await store.intelligence.getEventMap(ev.id)).toBeNull();
      expect(await store.get(sibling.id)).not.toBeNull();
    } finally {
      await store.close();
      await source.destroy();
    }
  });

  it('filters targets/personIds and streams every frame observation to recorder inside debounce window', () => {
    expect(
      motionSettings({
        enabled: true,
        mode: 'objects',
        targets: ['person', 'animal', 'vehicle', 'package'],
        recognizePeople: true,
        recordMap: true,
        performanceProfile: 'eco',
        minConfidence: 0.42,
      }),
    ).toEqual({
      enabled: true,
      mode: 'objects',
      targets: ['person', 'pet', 'vehicle', 'package'],
      recognizePeople: true,
      recordMap: true,
      performanceProfile: 'eco',
      minConfidence: 0.42,
    });

    const recorded: Array<{ cameraId: string; kind: string; frameIndex?: number }> = [];
    const triggered: Array<{ cameraId: string; kind: string }> = [];
    const personId = '6a57c7e9-7923-458c-90ce-b29a78fa3565';
    const motion = new Motion({
      ha: { stream: async () => 'rtsp://fixture.invalid/live' },
      recorder: {
        recordObservation: (cameraId, obs) => {
          recorded.push({ cameraId, kind: obs.kind, frameIndex: obs.frameIndex });
        },
        trigger: (cameraId, kind) => {
          triggered.push({ cameraId, kind });
        },
      },
      warm: { leases: new Map() },
      config: { recording_enabled: true },
      cluster: { nodes: () => [], health: new Map() },
    });

    const now = Date.now();
    const camera = {
      id: 'camera.entry',
      enabled: true,
      available: true,
      motionDetection: {
        enabled: true,
        mode: 'objects' as const,
        targets: ['person' as const, 'package' as const],
        personIds: [personId],
        recordMap: true,
      },
    };
    motion.sync([camera]);
    motion.jobs.set('camera.entry', {
      id: 'job-entry',
      local: true,
      mode: 'objects',
      state: 'running',
      delivered: {},
    });

    // Vehicle is filtered out by targets.
    motion.deliver(camera, { kind: 'vehicle', frameIndex: 1, at: now });
    // Unknown person is filtered out by personIds.
    motion.deliver(camera, { kind: 'person', frameIndex: 2, at: now + 100 });
    // Matching person arrives twice within 3000ms debounce window:
    // BOTH frames must reach recordObservation, while trigger fires once.
    motion.deliver(camera, {
      kind: 'person',
      frameIndex: 3,
      personId,
      personName: 'Анна',
      at: now + 200,
    });
    motion.deliver(camera, {
      kind: 'person',
      frameIndex: 4,
      personId,
      personName: 'Анна',
      at: now + 600,
    });
    // Package arrives 800ms later -> recorded immediately.
    motion.deliver(camera, { kind: 'package', frameIndex: 5, at: now + 800 });

    expect(recorded).toEqual([
      { cameraId: 'camera.entry', kind: 'person', frameIndex: 3 },
      { cameraId: 'camera.entry', kind: 'person', frameIndex: 4 },
      { cameraId: 'camera.entry', kind: 'package', frameIndex: 5 },
    ]);
    expect(triggered).toEqual([
      { cameraId: 'camera.entry', kind: 'person' },
      { cameraId: 'camera.entry', kind: 'package' },
    ]);
  });
});
