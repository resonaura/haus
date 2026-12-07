/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { randomUUID } from 'node:crypto';
import { DataSource, LessThan, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import type { EntityManager } from 'typeorm';
import {
  boolLiteral,
  isPostgresSource,
  isSupportedDataSource,
  sqlParams,
} from '../storage/dialect.js';
import {
  getDataSourcePendingQueue,
  scheduleDataSourceOperation,
  type Transactions,
} from '../storage/transactions.js';
import {
  type CameraAvailabilityRecord,
  type EventDetection,
  type EventRecord,
  type RecordingEventListOptions,
} from './recording.types.js';
import { toEventRecord, toRawEvent } from './recording.mapper.js';
import { RecordingQueries } from './recording.queries.js';
import {
  CameraAvailabilityEntity,
  EventArchiveStateEntity,
  RecordingEventEntity,
  RecordingSettingEntity,
} from './recording.entities.js';
import type { CameraAvailabilityRow, RecordingEventRow } from './recording.entities.js';
import { RecordingMediaManager, type MissingLocalMedia } from './recording.media.js';
import { RecordingArchiveCatalog } from './recording.archive.js';
import {
  ActivityIntelligenceStore,
  buildEventDetection,
  type ActivityObservationInput,
} from './intelligence/index.js';

export * from './recording.types.js';
export * from './recording.media.js';

export class RecordingStore {
  readonly media: string;
  private readonly mediaManager: RecordingMediaManager;
  private readonly queries: RecordingQueries;
  private readonly transactions?: Transactions;
  private readonly isPg: boolean;
  readonly archive: RecordingArchiveCatalog;
  readonly intelligence: ActivityIntelligenceStore;
  private acceptingWrites = true;
  private closeTask: Promise<void> | null = null;
  private readonly overrideCache = new Map<string, Record<string, unknown>>();

  constructor(
    readonly source: DataSource,
    mediaPath: string,
    transactions?: Transactions,
  ) {
    if (!isSupportedDataSource(source)) {
      throw Error('invalid_recording_source');
    }
    this.isPg = isPostgresSource(source);
    this.media = mediaPath;
    this.transactions = transactions;
    this.queries = new RecordingQueries(source);
    this.mediaManager = new RecordingMediaManager(this.media, this);
    this.archive = new RecordingArchiveCatalog({
      isPg: this.isPg,
      read: (operation) => this.read(operation),
      write: (operation) => this.write(operation),
    });
    this.intelligence = new ActivityIntelligenceStore({
      read: (operation) => this.read(operation),
      write: (operation) => this.write(operation),
    });
  }

  isMediaPinned(id: string): boolean {
    return this.mediaManager.isMediaPinned(id);
  }
  isMediaEvicting(id: string): boolean {
    return this.mediaManager.isMediaEvicting(id);
  }

  overridesSnapshot(): Record<string, Record<string, unknown>> {
    return Object.fromEntries(this.overrideCache.entries());
  }

  overrides(): Promise<Record<string, unknown>> {
    return this.read(async (manager) => {
      const rows = await manager.find(RecordingSettingEntity);
      const result: Record<string, unknown> = {};
      this.overrideCache.clear();
      for (const row of rows) {
        const parsed: unknown = JSON.parse(row.value);
        result[row.id] = parsed;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.overrideCache.set(row.id, parsed as Record<string, unknown>);
        }
      }
      return result;
    });
  }

  async setCamera(id: string, value: Record<string, unknown>): Promise<void> {
    await this.write(async (manager) => {
      await manager.upsert(RecordingSettingEntity, { id, value: JSON.stringify(value) }, ['id']);
      this.overrideCache.set(id, { ...value });
    });
  }

  patchCamera(id: string, changes: Record<string, unknown>): Promise<void> {
    return this.write(async (manager) => {
      const row = await manager.findOneBy(RecordingSettingEntity, { id });
      const previous: unknown = row ? JSON.parse(row.value) : undefined;
      const settings =
        previous && typeof previous === 'object' && !Array.isArray(previous)
          ? (previous as Record<string, unknown>)
          : {};
      const merged = { ...settings, ...changes };
      await manager.upsert(RecordingSettingEntity, { id, value: JSON.stringify(merged) }, ['id']);
      this.overrideCache.set(id, merged);
    });
  }

  observeAvailability(cameraId: string, state: string, at = Date.now()): Promise<void> {
    if (!['online', 'offline', 'unknown'].includes(state)) {
      return Promise.reject(Error('invalid_availability'));
    }
    return this.write(async (manager) => {
      const previous = await manager.findOne(CameraAvailabilityEntity, {
        where: { cameraId },
        order: { startAt: 'DESC' },
      });
      if (previous && at < previous.endAt) return;
      if (previous && at - previous.endAt <= 45000) {
        await manager.update(
          CameraAvailabilityEntity,
          { cameraId, startAt: previous.startAt },
          { endAt: at },
        );
        if (previous.state === state) return;
      }
      const row: CameraAvailabilityRow = { cameraId, startAt: at, endAt: at, state };
      await manager.upsert(CameraAvailabilityEntity, row, ['cameraId', 'startAt']);
    });
  }

  async availability({
    cameraId,
    from = 0,
    to = Date.now(),
  }: { cameraId?: string; from?: number; to?: number } = {}): Promise<CameraAvailabilityRecord[]> {
    const where = {
      endAt: MoreThanOrEqual(from),
      startAt: LessThanOrEqual(to),
      ...(cameraId ? { cameraId } : {}),
    };
    const rows = await this.read((manager) =>
      manager.find(CameraAvailabilityEntity, {
        where,
        order: { startAt: 'DESC' },
        take: 5000,
      }),
    );
    return rows.reverse().map((row) => ({
      cameraId: row.cameraId,
      startAt: Math.max(from, row.startAt),
      endAt: Math.min(to, row.endAt),
      state: row.state,
    }));
  }

  async create(
    cameraId: string,
    kind: string,
    at: number,
    endAt: number,
    sensorId?: string,
    observation?: ActivityObservationInput,
  ): Promise<EventRecord> {
    const id = randomUUID();
    const row: Partial<RecordingEventRow> = {
      id,
      cameraId,
      startAt: at,
      endAt,
      status: 'recording',
      kinds: JSON.stringify([kind]),
      detections: JSON.stringify([buildEventDetection(kind, at, sensorId, observation)]),
    };
    await this.write(async (manager) => {
      await manager.insert(RecordingEventEntity, row);
      if (observation)
        await this.intelligence.recordObservationsWith(manager, id, cameraId, at, [observation]);
    });
    const event = await this.get(id);
    if (!event) throw Error('recording_event_missing');
    return event;
  }

  async adoptActivity(event: {
    id: string;
    cameraId: string;
    startAt: number;
    endAt: number;
    kinds: string[];
    observations?: ActivityObservationInput[];
  }): Promise<EventRecord | null> {
    const detections = event.observations?.length
      ? event.observations
          .slice(0, 64)
          .map((obs) => buildEventDetection(obs.kind, obs.capturedAt, 'haus_activity_assist', obs))
      : [{ kind: event.kinds[0], at: event.startAt, sensorId: 'haus_activity_assist' }];
    const row: Partial<RecordingEventRow> = {
      id: event.id,
      cameraId: event.cameraId,
      startAt: event.startAt,
      endAt: event.endAt,
      status: 'recording',
      kinds: JSON.stringify(event.kinds),
      detections: JSON.stringify(detections),
      localOriginal: false,
      localPlayback: false,
    };
    await this.write(async (manager) => {
      await manager.createQueryBuilder().insert().into(RecordingEventEntity).values(row).orIgnore().execute();
      if (event.observations?.length)
        await this.intelligence.recordObservationsWith(
          manager,
          event.id,
          event.cameraId,
          event.startAt,
          event.observations,
        );
    });
    return this.get(event.id);
  }

  async interruptActivity(id: string, reason?: string): Promise<void> {
    await this.write(async (manager) => {
      await manager
        .createQueryBuilder()
        .update(RecordingEventEntity)
        .set({
          status: 'interrupted',
          error:
            reason === 'storage_full'
              ? 'The NVR did not have enough space to complete this event.'
              : 'The NVR source or node interrupted this event; complete footage is unavailable.',
          localOriginal: false,
          localPlayback: false,
        })
        .where('id = :id AND status != :ready AND bytes = 0', { id, ready: 'ready' })
        .execute();
    });
  }

  async extend(
    id: string,
    kind: string,
    at: number,
    endAt: number,
    sensorId?: string,
    maxEndAt = Infinity,
    observation?: ActivityObservationInput,
  ): Promise<EventRecord | null> {
    return this.write(async (manager) => {
      const old = await manager.findOneBy(RecordingEventEntity, { id });
      if (!old || old.status !== 'recording') return null;
      const detections = [
        ...(JSON.parse(old.detections) as EventDetection[]),
        buildEventDetection(kind, at, sensorId, observation),
      ].slice(-500);
      const kinds = [...new Set([...(JSON.parse(old.kinds as string) as string[]), kind])];
      const nextStartAt = Math.min(old.startAt, at);
      await manager.update(RecordingEventEntity, { id }, {
        startAt: nextStartAt,
        endAt: Math.min(maxEndAt, Math.max(old.endAt, endAt)),
        kinds: JSON.stringify(kinds),
        detections: JSON.stringify(detections),
      });
      if (observation) {
        const origin = old.mediaStartAt ?? nextStartAt;
        await this.intelligence.recordObservationsWith(manager, id, old.cameraId, origin, [observation]);
      }
      const updated = await manager.findOneBy(RecordingEventEntity, { id });
      return updated ? toEventRecord(toRawEvent(updated)) : null;
    });
  }

  async extendTail(id: string, endAt: number): Promise<EventRecord | null> {
    return this.write(async (manager) => {
      const row = await manager.findOneBy(RecordingEventEntity, { id });
      if (!row) return null;
      if (row.status === 'recording') {
        await manager.update(RecordingEventEntity, { id }, { endAt: Math.max(row.endAt, endAt) });
      }
      const updated = await manager.findOneBy(RecordingEventEntity, { id });
      return updated ? toEventRecord(toRawEvent(updated)) : null;
    });
  }

  async finish(
    id: string,
    {
      status = 'ready',
      duration = 0,
      bytes = 0,
      error = null,
      playbackVersion = 0,
      mediaStartAt = null,
    }: {
      status?: string;
      duration?: number;
      bytes?: number;
      error?: string | null;
      playbackVersion?: number;
      mediaStartAt?: number | null;
    } = {},
  ): Promise<EventRecord | null> {
    await this.write(async (manager) => {
      await this.archive.clearWith(manager, id);
      const current = await manager.findOneBy(RecordingEventEntity, { id });
      const resolvedMediaStart = mediaStartAt ?? current?.mediaStartAt ?? null;
      await manager.update(RecordingEventEntity, { id }, {
        status,
        duration,
        bytes,
        error,
        playbackVersion,
        mediaStartAt: resolvedMediaStart,
        localOriginal: true,
      });
      if (resolvedMediaStart !== null) {
        await this.intelligence.alignEventMediaStartWith(manager, id, resolvedMediaStart);
      }
    });
    return this.get(id);
  }

  async get(id: string): Promise<EventRecord | null> {
    return this.read(async (manager) => {
      const row = await manager.findOneBy(RecordingEventEntity, { id });
      return row ? toEventRecord(toRawEvent(row)) : null;
    });
  }

  async setPlayback(
    id: string,
    bytes: number,
    version = 1,
    diagnostics: Record<string, unknown> = {},
  ): Promise<void> {
    await this.write(async (manager) => {
      await this.archive.clearWith(manager, id, 'prepared');
      await manager.query(
        sqlParams(
          this.isPg,
          `UPDATE events SET playback_version=?,playback_bytes=?,playback_info=?,local_playback=${boolLiteral(this.isPg, true)},media_revision=media_revision+1 WHERE id=?`,
        ),
        [version, bytes, JSON.stringify(diagnostics), id],
      );
    });
  }

  async clearArchive(id: string, variant?: string): Promise<void> {
    await this.write((manager) => this.archive.clearWith(manager, id, variant));
  }

  async archiveGeneration(): Promise<number> {
    return this.read(async (manager) => {
      const row = await manager.findOneBy(EventArchiveStateEntity, { id: 1 });
      if (!row) throw Error('recording_archive_state_missing');
      return row.generation;
    });
  }

  async markArchiveChanged(): Promise<void> {
    await this.write(async (manager) => {
      await manager.query('UPDATE event_archive_state SET generation=generation+1 WHERE id=1');
    });
  }

  list(options: RecordingEventListOptions = {}): Promise<{
    events: EventRecord[];
    newestCursor: string | null;
    nextCursor: string | null;
  }> {
    return this.read(() => this.queries.list(options));
  }

  recordedDays(options: { cameraId: string; boundaries: number[] }): Promise<number[]> {
    return this.read(() => this.queries.recordedDays(options));
  }

  recording(): Promise<EventRecord[]> {
    return this.read(() => this.queries.recording());
  }

  totals() {
    return this.read(() => this.queries.totals());
  }

  path(id: string, extension = 'mp4'): string {
    return this.mediaManager.path(id, extension);
  }

  setLocal(id: string, variant: 'original' | 'prepared', present: boolean): Promise<void> {
    if (!['original', 'prepared'].includes(variant))
      return Promise.reject(Error('invalid_archive_variant'));
    const property = variant === 'original' ? 'localOriginal' : 'localPlayback';
    return this.write(async (manager) => {
      await manager.update(RecordingEventEntity, { id }, { [property]: present });
    });
  }

  pinMedia(id: string, signal?: AbortSignal): Promise<() => void> {
    return this.mediaManager.pinMedia(id, signal);
  }

  evictMedia(id: string): (() => void) | null {
    return this.mediaManager.evictMedia(id);
  }

  reconcileLocalMedia(probe?: (path: string) => Promise<unknown>): Promise<void> {
    return this.mediaManager.reconcileLocalMedia(probe);
  }

  prune(
    options: { retention_days: number; max_storage_gb?: number },
    now = Date.now(),
  ): Promise<number> {
    return this.mediaManager.prune(options, now);
  }

  listLocalMedia(cursor: string, limit: number) {
    return this.read(() => this.queries.listLocalMedia(cursor, limit));
  }

  setLocalMedia(items: readonly MissingLocalMedia[]): Promise<void> {
    return this.write(async (manager) => {
      for (const item of items) {
        const property = item.variant === 'original' ? 'localOriginal' : 'localPlayback';
        await manager.update(RecordingEventEntity, { id: item.id }, { [property]: false });
      }
    });
  }

  async deleteAvailabilityBefore(cutoff: number): Promise<void> {
    await this.write(async (manager) => {
      await manager.delete(CameraAvailabilityEntity, { endAt: LessThan(cutoff) });
    });
  }

  listPrunableEvents() {
    return this.read(() => this.queries.listPrunableEvents());
  }

  async deleteEvent(id: string): Promise<void> {
    await this.write(async (manager) => {
      await this.intelligence.deleteEventDataWith(manager, id);
      await manager.delete(RecordingEventEntity, { id });
    });
  }

  close(): Promise<void> {
    if (this.closeTask) return this.closeTask;
    this.acceptingWrites = false;
    if (this.transactions) {
      this.closeTask = this.transactions.drain();
      return this.closeTask;
    }
    const pending = getDataSourcePendingQueue(this.source);
    this.closeTask = (async () => {
      await pending;
      if (this.source.isInitialized) await this.source.destroy();
    })();
    return this.closeTask;
  }

  private async write<T>(operation: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (!this.acceptingWrites) throw Error('recording_store_closed');
    if (this.transactions) return this.transactions.run(operation);
    const isolation = this.isPg ? 'READ COMMITTED' : 'SERIALIZABLE';
    return scheduleDataSourceOperation(this.source, () =>
      this.source.transaction(isolation, operation),
    );
  }

  private read<T>(operation: (manager: EntityManager) => Promise<T>): Promise<T> {
    if (!this.acceptingWrites) return Promise.reject(Error('recording_store_closed'));
    if (this.transactions) return this.transactions.read(operation);
    return scheduleDataSourceOperation(this.source, () => operation(this.source.manager));
  }
}
