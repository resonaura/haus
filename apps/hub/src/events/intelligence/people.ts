/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { KnownPersonProfile } from '@haus/ai';
import {
  ActivityKnownPersonEntity,
  ActivityPersonSampleEntity,
  type ActivityKnownPersonRow,
  type ActivityPersonSampleRow,
} from '../../storage/activity/entities.js';
import type { KnownPersonRecord, KnownPersonSampleRecord } from './types.js';

export interface ActivityCatalogOps {
  read<T>(operation: (manager: EntityManager) => Promise<T>): Promise<T>;
  write<T>(operation: (manager: EntityManager) => Promise<T>): Promise<T>;
}

const VALID_MODELS = new Set(['sface-v1', 'appearance-v1']);

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') throw Error('invalid_person_name');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 80) throw Error('invalid_person_name');
  return trimmed;
}

function cleanNotes(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw Error('invalid_person_notes');
  const trimmed = raw.trim();
  if (trimmed.length > 240) throw Error('invalid_person_notes');
  return trimmed || null;
}

function cleanEmbedding(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length < 16 || raw.length > 512) {
    throw Error('invalid_person_embedding');
  }
  const values = raw.map((item) => Number(item));
  if (values.some((n) => !Number.isFinite(n))) throw Error('invalid_person_embedding');
  let normSq = 0;
  for (const n of values) normSq += n * n;
  const norm = Math.sqrt(normSq);
  if (norm < 1e-6) throw Error('invalid_person_embedding');
  return values.map((n) => Math.round((n / norm) * 10000) / 10000);
}

function toPersonRecord(
  row: ActivityKnownPersonRow,
  samples: readonly ActivityPersonSampleRow[],
): KnownPersonRecord {
  const models = [...new Set(samples.map((s) => s.model))];
  return {
    id: row.id,
    name: row.name,
    ...(row.notes ? { notes: row.notes } : {}),
    enabled: Boolean(row.enabled),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
    ...(row.lastSeenAt !== null ? { lastSeenAt: Number(row.lastSeenAt) } : {}),
    ...(row.lastCameraId ? { lastCameraId: row.lastCameraId } : {}),
    seenCount: Number(row.seenCount),
    sampleCount: samples.length,
    models,
  };
}

function toSampleRecord(row: ActivityPersonSampleRow): KnownPersonSampleRecord {
  let sourceBox: [number, number, number, number] | undefined;
  if (row.sourceBox) {
    try {
      const parsed = JSON.parse(row.sourceBox) as unknown;
      if (Array.isArray(parsed) && parsed.length === 4) {
        sourceBox = parsed.map((n) => Number(n)) as [number, number, number, number];
      }
    } catch {}
  }
  return {
    id: row.id,
    personId: row.personId,
    model: row.model,
    dimensions: Number(row.dimensions),
    embedding: JSON.parse(row.embedding) as number[],
    ...(row.sourceEventId ? { sourceEventId: row.sourceEventId } : {}),
    ...(row.sourceFrameIndex !== null ? { sourceFrameIndex: Number(row.sourceFrameIndex) } : {}),
    ...(sourceBox ? { sourceBox } : {}),
    createdAt: Number(row.createdAt),
  };
}

/** TypeORM repository for enrolled known people and their compact recognition embeddings. */
export class ActivityPeopleCatalog {
  constructor(private readonly ops: ActivityCatalogOps) {}

  list(): Promise<KnownPersonRecord[]> {
    return this.ops.read(async (manager) => {
      const people = await manager.find(ActivityKnownPersonEntity, { order: { name: 'ASC' } });
      if (people.length === 0) return [];
      const samples = await manager.find(ActivityPersonSampleEntity);
      const byPerson = new Map<string, ActivityPersonSampleRow[]>();
      for (const sample of samples) {
        const bucket = byPerson.get(sample.personId) ?? [];
        bucket.push(sample);
        byPerson.set(sample.personId, bucket);
      }
      return people.map((person) => toPersonRecord(person, byPerson.get(person.id) ?? []));
    });
  }

  get(id: string): Promise<(KnownPersonRecord & { samples: KnownPersonSampleRecord[] }) | null> {
    return this.ops.read(async (manager) => {
      const row = await manager.findOneBy(ActivityKnownPersonEntity, { id });
      if (!row) return null;
      const samples = await manager.find(ActivityPersonSampleEntity, {
        where: { personId: id },
        order: { createdAt: 'DESC' },
      });
      return { ...toPersonRecord(row, samples), samples: samples.map(toSampleRecord) };
    });
  }

  /** Lightweight projection pushed to VisionWorker / NVR nodes for local matching. */
  workerProfiles(): Promise<KnownPersonProfile[]> {
    return this.ops.read(async (manager) => {
      const people = await manager.find(ActivityKnownPersonEntity, { where: { enabled: true } });
      if (people.length === 0) return [];
      const samples = await manager.find(ActivityPersonSampleEntity);
      const byPerson = new Map<string, ActivityPersonSampleRow[]>();
      for (const sample of samples) {
        const bucket = byPerson.get(sample.personId) ?? [];
        bucket.push(sample);
        byPerson.set(sample.personId, bucket);
      }
      return people
        .map((person) => ({
          id: person.id,
          name: person.name,
          samples: (byPerson.get(person.id) ?? []).slice(0, 16).map((s) => ({
            model: s.model,
            embedding: JSON.parse(s.embedding) as number[],
          })),
        }))
        .filter((profile) => profile.samples.length > 0);
    });
  }

  async create(input: {
    name: string;
    notes?: string | null;
    enabled?: boolean;
    samples?: Array<{
      model: string;
      embedding: number[];
      sourceEventId?: string;
      sourceFrameIndex?: number;
      sourceBox?: [number, number, number, number];
    }>;
  }): Promise<KnownPersonRecord> {
    const name = cleanName(input.name);
    const notes = cleanNotes(input.notes);
    const enabled = input.enabled !== false;
    const now = Date.now();
    const id = randomUUID();

    return this.ops.write(async (manager) => {
      const count = await manager.count(ActivityKnownPersonEntity);
      if (count >= 128) throw Error('known_people_limit_reached');
      const row: ActivityKnownPersonRow = {
        id,
        name,
        notes,
        enabled,
        createdAt: now,
        updatedAt: now,
        lastSeenAt: null,
        lastCameraId: null,
        seenCount: 0,
      };
      await manager.insert(ActivityKnownPersonEntity, row);
      const savedSamples: ActivityPersonSampleRow[] = [];
      for (const sample of (input.samples ?? []).slice(0, 16)) {
        savedSamples.push(await this.insertSampleWith(manager, id, sample, now));
      }
      return toPersonRecord(row, savedSamples);
    });
  }

  async update(
    id: string,
    patch: { name?: string; notes?: string | null; enabled?: boolean },
  ): Promise<KnownPersonRecord | null> {
    return this.ops.write(async (manager) => {
      const existing = await manager.findOneBy(ActivityKnownPersonEntity, { id });
      if (!existing) return null;
      const updates: Partial<ActivityKnownPersonRow> = { updatedAt: Date.now() };
      if (patch.name !== undefined) updates.name = cleanName(patch.name);
      if (patch.notes !== undefined) updates.notes = cleanNotes(patch.notes);
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw Error('invalid_person_enabled');
        updates.enabled = patch.enabled;
      }
      await manager.update(ActivityKnownPersonEntity, { id }, updates);
      const updated = await manager.findOneBy(ActivityKnownPersonEntity, { id });
      if (!updated) return null;
      const samples = await manager.findBy(ActivityPersonSampleEntity, { personId: id });
      return toPersonRecord(updated, samples);
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.ops.write(async (manager) => {
      const existing = await manager.findOneBy(ActivityKnownPersonEntity, { id });
      if (!existing) return false;
      await manager.delete(ActivityPersonSampleEntity, { personId: id });
      await manager.delete(ActivityKnownPersonEntity, { id });
      return true;
    });
  }

  async addSample(
    personId: string,
    sample: {
      model: string;
      embedding: number[];
      sourceEventId?: string;
      sourceFrameIndex?: number;
      sourceBox?: [number, number, number, number];
    },
  ): Promise<KnownPersonSampleRecord> {
    return this.ops.write(async (manager) => {
      const person = await manager.findOneBy(ActivityKnownPersonEntity, { id: personId });
      if (!person) throw Error('person_not_found');
      const existingCount = await manager.countBy(ActivityPersonSampleEntity, { personId });
      if (existingCount >= 16) throw Error('person_samples_limit_reached');
      const now = Date.now();
      const row = await this.insertSampleWith(manager, personId, sample, now);
      await manager.update(ActivityKnownPersonEntity, { id: personId }, { updatedAt: now });
      return toSampleRecord(row);
    });
  }

  async removeSample(personId: string, sampleId: string): Promise<boolean> {
    return this.ops.write(async (manager) => {
      const deleted = await manager.delete(ActivityPersonSampleEntity, {
        id: sampleId,
        personId,
      });
      if ((deleted.affected ?? 0) > 0) {
        await manager.update(
          ActivityKnownPersonEntity,
          { id: personId },
          { updatedAt: Date.now() },
        );
        return true;
      }
      return false;
    });
  }

  private async insertSampleWith(
    manager: EntityManager,
    personId: string,
    sample: {
      model: string;
      embedding: number[];
      sourceEventId?: string;
      sourceFrameIndex?: number;
      sourceBox?: [number, number, number, number];
    },
    now: number,
  ): Promise<ActivityPersonSampleRow> {
    if (!VALID_MODELS.has(sample.model)) throw Error('invalid_person_model');
    const embedding = cleanEmbedding(sample.embedding);
    const row: ActivityPersonSampleRow = {
      id: randomUUID(),
      personId,
      model: sample.model,
      dimensions: embedding.length,
      embedding: JSON.stringify(embedding),
      sourceEventId: sample.sourceEventId ?? null,
      sourceFrameIndex:
        typeof sample.sourceFrameIndex === 'number' && Number.isInteger(sample.sourceFrameIndex)
          ? sample.sourceFrameIndex
          : null,
      sourceBox:
        sample.sourceBox && sample.sourceBox.length === 4 ? JSON.stringify(sample.sourceBox) : null,
      createdAt: now,
    };
    await manager.insert(ActivityPersonSampleEntity, row);
    return row;
  }
}
