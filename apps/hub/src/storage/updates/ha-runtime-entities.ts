/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { EntitySchema } from 'typeorm';

export type HaRuntimeUpdateStatus = 'running' | 'completed' | 'failed' | 'interrupted';
export type HaRuntimeUpdatePhase =
  | 'preparing'
  | 'installing_core'
  | 'installing_dependencies'
  | 'validating'
  | 'restarting'
  | 'verifying'
  | 'rolling_back';

export interface HaRuntimeUpdateRow {
  operationId: string;
  ownerHubId: string;
  targetVersion: string;
  previousVersion: string;
  expectedEntryIds: string;
  status: HaRuntimeUpdateStatus;
  phase: HaRuntimeUpdatePhase;
  errorCode: string | null;
  activeKey: string | null;
  revision: number;
  startedAt: string;
  updatedAt: string;
}

export const HaRuntimeUpdateEntity = new EntitySchema<HaRuntimeUpdateRow>({
  name: 'HaRuntimeUpdate',
  tableName: 'ha_runtime_updates',
  columns: {
    operationId: { type: 'text', primary: true, name: 'operation_id' },
    ownerHubId: { type: 'text', name: 'owner_hub_id' },
    targetVersion: { type: 'text', name: 'target_version' },
    previousVersion: { type: 'text', name: 'previous_version' },
    expectedEntryIds: { type: 'text', name: 'expected_entry_ids' },
    status: { type: 'text' },
    phase: { type: 'text' },
    errorCode: { type: 'text', name: 'error_code', nullable: true },
    activeKey: { type: 'text', name: 'active_key', nullable: true },
    revision: { type: 'integer', default: 1 },
    startedAt: { type: 'text', name: 'started_at' },
    updatedAt: { type: 'text', name: 'updated_at' },
  },
  indices: [
    { name: 'ha_runtime_updates_active_idx', columns: ['activeKey'], unique: true },
    { name: 'ha_runtime_updates_owner_idx', columns: ['ownerHubId', 'startedAt'] },
  ],
});
