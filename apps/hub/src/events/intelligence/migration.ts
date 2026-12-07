/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { Table, TableIndex } from 'typeorm';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  boolCol,
  boolDefault,
  floatCol,
  int64Col,
  isPostgresSource,
} from '../../storage/dialect.js';

/**
 * Purely additive migration for Activity Assist spatial maps, frame-accurate bounding-box
 * observations, camera heatmaps, and known-people recognition. Never modifies legacy events.
 */
export class ActivityIntelligence1796500000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const pg = isPostgresSource(runner);
    const int64 = int64Col(pg);
    const flt = floatCol(pg);
    const bool = boolCol(pg);
    const defTrue = boolDefault(pg, true);

    const tables: Table[] = [
      new Table({
        name: 'activity_known_people',
        columns: [
          { name: 'id', type: 'text', isPrimary: true },
          { name: 'name', type: 'text' },
          { name: 'notes', type: 'text', isNullable: true },
          { name: 'enabled', type: bool, default: defTrue },
          { name: 'created_at', type: int64 },
          { name: 'updated_at', type: int64 },
          { name: 'last_seen_at', type: int64, isNullable: true },
          { name: 'last_camera_id', type: 'text', isNullable: true },
          { name: 'seen_count', type: 'integer', default: 0 },
        ],
      }),
      new Table({
        name: 'activity_person_samples',
        columns: [
          { name: 'id', type: 'text', isPrimary: true },
          { name: 'person_id', type: 'text' },
          { name: 'model', type: 'text' },
          { name: 'dimensions', type: 'integer' },
          { name: 'embedding', type: 'text' },
          { name: 'source_event_id', type: 'text', isNullable: true },
          { name: 'source_frame_index', type: 'integer', isNullable: true },
          { name: 'source_box', type: 'text', isNullable: true },
          { name: 'created_at', type: int64 },
        ],
      }),
      new Table({
        name: 'event_activity_tracks',
        columns: [
          { name: 'event_id', type: 'text', isPrimary: true },
          { name: 'track_index', type: 'integer', isPrimary: true },
          { name: 'camera_id', type: 'text' },
          { name: 'kind', type: 'text' },
          { name: 'label', type: 'text' },
          { name: 'person_id', type: 'text', isNullable: true },
          { name: 'person_name', type: 'text', isNullable: true },
          { name: 'person_score', type: flt, isNullable: true },
          { name: 'best_confidence', type: flt },
          { name: 'first_seen_at', type: int64 },
          { name: 'last_seen_at', type: int64 },
          { name: 'first_frame_index', type: 'integer' },
          { name: 'last_frame_index', type: 'integer' },
          { name: 'best_frame_index', type: 'integer' },
          { name: 'best_frame_at', type: int64 },
          { name: 'best_frame_offset_ms', type: 'integer' },
          { name: 'frame_width', type: 'integer' },
          { name: 'frame_height', type: 'integer' },
          { name: 'best_box_x1', type: flt },
          { name: 'best_box_y1', type: flt },
          { name: 'best_box_x2', type: flt },
          { name: 'best_box_y2', type: flt },
          { name: 'best_pixel_x1', type: 'integer' },
          { name: 'best_pixel_y1', type: 'integer' },
          { name: 'best_pixel_x2', type: 'integer' },
          { name: 'best_pixel_y2', type: 'integer' },
          { name: 'sample_count', type: 'integer', default: 1 },
          { name: 'path_points', type: 'text' },
        ],
      }),
      new Table({
        name: 'event_activity_observations',
        columns: [
          { name: 'event_id', type: 'text', isPrimary: true },
          { name: 'frame_index', type: 'integer', isPrimary: true },
          { name: 'track_index', type: 'integer', isPrimary: true },
          { name: 'camera_id', type: 'text' },
          { name: 'captured_at', type: int64 },
          { name: 'frame_offset_ms', type: 'integer' },
          { name: 'kind', type: 'text' },
          { name: 'label', type: 'text' },
          { name: 'confidence', type: flt },
          { name: 'person_id', type: 'text', isNullable: true },
          { name: 'person_name', type: 'text', isNullable: true },
          { name: 'person_score', type: flt, isNullable: true },
          { name: 'frame_width', type: 'integer' },
          { name: 'frame_height', type: 'integer' },
          { name: 'box_x1', type: flt },
          { name: 'box_y1', type: flt },
          { name: 'box_x2', type: flt },
          { name: 'box_y2', type: flt },
          { name: 'pixel_x1', type: 'integer' },
          { name: 'pixel_y1', type: 'integer' },
          { name: 'pixel_x2', type: 'integer' },
          { name: 'pixel_y2', type: 'integer' },
          { name: 'cell_x', type: 'integer' },
          { name: 'cell_y', type: 'integer' },
        ],
      }),
      new Table({
        name: 'camera_activity_heatmap',
        columns: [
          { name: 'camera_id', type: 'text', isPrimary: true },
          { name: 'kind', type: 'text', isPrimary: true },
          { name: 'cell_x', type: 'integer', isPrimary: true },
          { name: 'cell_y', type: 'integer', isPrimary: true },
          { name: 'hit_count', type: 'integer', default: 0 },
          { name: 'last_seen_at', type: int64 },
          { name: 'last_event_id', type: 'text', isNullable: true },
          { name: 'last_frame_index', type: 'integer', isNullable: true },
          { name: 'last_box_x1', type: flt, isNullable: true },
          { name: 'last_box_y1', type: flt, isNullable: true },
          { name: 'last_box_x2', type: flt, isNullable: true },
          { name: 'last_box_y2', type: flt, isNullable: true },
        ],
      }),
    ];

    for (const table of tables) {
      if (!(await runner.hasTable(table.name))) {
        await runner.createTable(table);
      }
    }

    const indexSpecs: Array<{ table: string; index: TableIndex }> = [
      {
        table: 'activity_known_people',
        index: new TableIndex({ name: 'activity_known_people_name', columnNames: ['name'] }),
      },
      {
        table: 'activity_person_samples',
        index: new TableIndex({
          name: 'activity_person_samples_person',
          columnNames: ['person_id', 'model'],
        }),
      },
      {
        table: 'event_activity_tracks',
        index: new TableIndex({
          name: 'event_activity_tracks_camera_time',
          columnNames: ['camera_id', 'first_seen_at'],
        }),
      },
      {
        table: 'event_activity_tracks',
        index: new TableIndex({
          name: 'event_activity_tracks_kind',
          columnNames: ['camera_id', 'kind', 'first_seen_at'],
        }),
      },
      {
        table: 'event_activity_tracks',
        index: new TableIndex({
          name: 'event_activity_tracks_person',
          columnNames: ['person_id', 'first_seen_at'],
        }),
      },
      {
        table: 'event_activity_observations',
        index: new TableIndex({
          name: 'event_activity_obs_event_offset',
          columnNames: ['event_id', 'frame_offset_ms'],
        }),
      },
      {
        table: 'event_activity_observations',
        index: new TableIndex({
          name: 'event_activity_obs_camera_cell',
          columnNames: ['camera_id', 'kind', 'cell_x', 'cell_y'],
        }),
      },
      {
        table: 'event_activity_observations',
        index: new TableIndex({
          name: 'event_activity_obs_camera_time',
          columnNames: ['camera_id', 'captured_at'],
        }),
      },
      {
        table: 'camera_activity_heatmap',
        index: new TableIndex({
          name: 'camera_activity_heatmap_cam',
          columnNames: ['camera_id', 'last_seen_at'],
        }),
      },
    ];

    for (const { table, index } of indexSpecs) {
      const schema = await runner.getTable(table);
      if (schema && !schema.indices.some((existing) => existing.name === index.name)) {
        await runner.createIndex(table, index);
      }
    }
  }

  async down(): Promise<void> {
    throw Error('activity_intelligence_rollback_requires_explicit_data_migration');
  }
}
