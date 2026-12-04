/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HaRuntimeEnvironmentManager } from '@haus/kitsune';
import { HUB_AUTH_SERVICE } from '../../auth/tokens.js';
import type { HubAuthService } from '../../auth/service.js';
import { HUB_DATA_DIRECTORY } from '../../cluster/crypto/master-key.js';
import { CATALOG_TRANSACTIONS } from '../../storage/storage.module.js';
import type { Transactions } from '../../storage/transactions.js';
import {
  HaRuntimeUpdateEntity,
  type HaRuntimeUpdatePhase,
  type HaRuntimeUpdateRow,
  type HaRuntimeUpdateStatus,
} from '../../storage/updates/ha-runtime-entities.js';
import { HaFlowBridgeService } from '../ha-flow/bridge.service.js';
import { HubIntegrationEntryService } from '../entries.js';
import { CommissioningService } from '../service.js';

const VERIFY_TIMEOUT_MS = 120_000;
const RECENT_OPERATIONS = 30;
const HA_VERSION = /^\d{4}\.\d+\.\d+(?:(?:b|rc)\d+|\.dev\d+)?$/;

export interface HaRuntimeUpdateOperation {
  readonly operationId: string;
  readonly targetVersion: string;
  readonly previousVersion: string;
  readonly status: HaRuntimeUpdateStatus;
  readonly phase: HaRuntimeUpdatePhase;
  readonly errorCode?: string;
  readonly revision: number;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export interface HaRuntimeUpdateInfo {
  readonly installedVersion: string;
  readonly latestVersion: string;
  readonly updateAvailable: boolean;
  readonly releaseSource: string;
  readonly operation?: HaRuntimeUpdateOperation;
}

@Injectable()
export class HaRuntimeUpdatesService implements OnModuleInit {
  private readonly logger = new Logger(HaRuntimeUpdatesService.name);
  private readonly environments: HaRuntimeEnvironmentManager;
  private readonly ownerHubId: string;
  private readonly activeKey: string;

  constructor(
    @Inject(CATALOG_TRANSACTIONS) private readonly transactions: Transactions,
    @Inject(HUB_DATA_DIRECTORY) dataDirectory: string,
    @Inject(HUB_AUTH_SERVICE) auth: HubAuthService,
    private readonly commissioning: CommissioningService,
    private readonly entries: HubIntegrationEntryService,
    private readonly bridge: HaFlowBridgeService,
  ) {
    this.ownerHubId = auth.getIdentitySummary().hubId;
    this.activeKey = `ha-core:${this.ownerHubId}`;
    const flowDirectory = process.env.HAUS_HA_FLOW_DIR?.trim() || join(dataDirectory, 'ha-flow');
    this.environments = new HaRuntimeEnvironmentManager({
      storageDir: join(flowDirectory, 'runtime'),
    });
  }

  onModuleInit(): void {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    void this.recoverInterruptedUpdate().catch(() => {
      this.logger.warn('Could not recover the Home Assistant Core update operation.');
    });
  }

  async getUpdateInfo(): Promise<HaRuntimeUpdateInfo> {
    const active = await this.environments.inspectActive();
    const [upstream, operation] = await Promise.all([
      this.commissioning.catalog.checkUpstreamVersion(active.version).catch(() => undefined),
      this.activeOperation(),
    ]);
    const offeredVersion = upstream?.latestVersion;
    const validOffer =
      upstream?.updateAvailable && offeredVersion && HA_VERSION.test(offeredVersion)
        ? offeredVersion
        : undefined;
    return {
      installedVersion: active.version,
      latestVersion: validOffer ?? active.version,
      updateAvailable: validOffer !== undefined,
      releaseSource: upstream?.releaseSource ?? 'cached',
      ...(operation ? { operation: this.toPublicOperation(operation) } : {}),
    };
  }

  async startUpdate(version: string): Promise<HaRuntimeUpdateOperation> {
    const existing = await this.activeOperation();
    if (existing) {
      if (existing.targetVersion === version) return this.toPublicOperation(existing);
      throw Error('ha_runtime_update_in_progress');
    }
    const info = await this.getUpdateInfo();
    if (!info.updateAvailable || info.latestVersion !== version) {
      throw Error('ha_runtime_update_not_offered');
    }
    const health = await this.bridge.getRuntimeHealth();
    if (!health || health.haVersion !== info.installedVersion) {
      throw Error('ha_runtime_active_version_mismatch');
    }

    const expectedEntryIds = (await this.entries.listEntries())
      .filter((entry) => entry.state === 'loaded' && !entry.disabled_by)
      .map((entry) => entry.entry_id);
    const now = new Date().toISOString();
    const row: HaRuntimeUpdateRow = {
      operationId: randomUUID(),
      ownerHubId: this.ownerHubId,
      targetVersion: version,
      previousVersion: info.installedVersion,
      expectedEntryIds: JSON.stringify(expectedEntryIds),
      status: 'running',
      phase: 'preparing',
      errorCode: null,
      activeKey: this.activeKey,
      revision: 1,
      startedAt: now,
      updatedAt: now,
    };

    const created = await this.transactions.run(async (manager) => {
      const active = await manager.findOneBy(HaRuntimeUpdateEntity, { activeKey: this.activeKey });
      if (active) {
        if (active.targetVersion === version) return false;
        throw Error('ha_runtime_update_in_progress');
      }
      await manager.insert(HaRuntimeUpdateEntity, row);
      return true;
    });
    if (!created) {
      const active = await this.activeOperation();
      if (active?.targetVersion === version) return this.toPublicOperation(active);
      throw Error('ha_runtime_update_in_progress');
    }
    const operation = (await this.activeOperation()) ?? row;
    void this.runUpdate(operation).catch(() =>
      this.logger.error('Home Assistant Core update operation stopped unexpectedly.'),
    );
    return this.toPublicOperation(operation);
  }

  async getOperation(operationId: string): Promise<HaRuntimeUpdateOperation | undefined> {
    const row = await this.transactions.read((manager) =>
      manager.findOneBy(HaRuntimeUpdateEntity, { operationId, ownerHubId: this.ownerHubId }),
    );
    return row ? this.toPublicOperation(row) : undefined;
  }

  async hasActiveUpdate(): Promise<boolean> {
    return Boolean(await this.activeOperation());
  }

  async listOperations(): Promise<readonly HaRuntimeUpdateOperation[]> {
    const rows = await this.transactions.read((manager) =>
      manager.find(HaRuntimeUpdateEntity, {
        where: { ownerHubId: this.ownerHubId },
        order: { startedAt: 'DESC' },
        take: RECENT_OPERATIONS,
      }),
    );
    return rows.map((row) => this.toPublicOperation(row));
  }

  private async runUpdate(operation: HaRuntimeUpdateRow): Promise<void> {
    let previous: string | undefined;
    let switched = false;
    let activated = false;
    let releaseMaintenance: (() => void) | undefined;
    let phaseWrites: Promise<void> = Promise.resolve();
    try {
      previous = await this.environments.resolvePython(operation.previousVersion);
      const candidate = await this.environments.prepare(operation.targetVersion, (phase) => {
        phaseWrites = phaseWrites.then(() =>
          this.updateOperation(operation.operationId, { phase }),
        );
      });
      await phaseWrites;
      await this.updateOperation(operation.operationId, { phase: 'restarting' });
      releaseMaintenance = await this.bridge.runtimeMaintenance.begin();
      switched = true;
      const health = await this.bridge.restartRuntimeForUpdate(candidate.pythonBin);
      await this.updateOperation(operation.operationId, { phase: 'verifying' });
      await this.verifyCandidate(health, operation.targetVersion, operation);
      this.environments.activate(operation.targetVersion);
      activated = true;
    } catch (error: unknown) {
      await phaseWrites.catch(() => undefined);
      if (!switched) {
        const code =
          error instanceof Error && /^ha_[a-z0-9_]+$/.test(error.message)
            ? error.message
            : 'ha_runtime_update_failed';
        await this.finishOperation(operation.operationId, 'failed', code);
        return;
      }
      try {
        await this.updateOperation(operation.operationId, { phase: 'rolling_back' });
        if (activated) await this.environments.restoreActiveVersion(operation.previousVersion);
        if (!previous) throw Error('ha_runtime_previous_missing');
        const restored = await this.bridge.restartRuntimeForUpdate(previous);
        if (restored.haVersion !== operation.previousVersion)
          throw Error('ha_runtime_rollback_failed');
        await this.verifyCandidate(restored, operation.previousVersion, operation);
        await this.finishOperation(
          operation.operationId,
          'failed',
          'ha_runtime_update_rolled_back',
        );
        this.pruneRuntimes([operation.previousVersion]);
      } catch {
        await this.finishOperation(operation.operationId, 'failed', 'ha_runtime_rollback_failed');
      } finally {
        releaseMaintenance?.();
      }
      return;
    } finally {
      releaseMaintenance?.();
    }
    await this.finishOperation(operation.operationId, 'completed', null);
    this.pruneRuntimes([operation.targetVersion, operation.previousVersion]);
  }

  private async verifyCandidate(
    initialHealth: Awaited<ReturnType<HaFlowBridgeService['getRuntimeHealth']>>,
    version: string,
    operation: Pick<HaRuntimeUpdateRow, 'expectedEntryIds'>,
  ): Promise<void> {
    if (!initialHealth || initialHealth.haVersion !== version)
      throw Error('ha_runtime_candidate_version_mismatch');
    const expected = this.parseEntryIds(operation.expectedEntryIds);
    if (expected.length === 0) return;
    const deadline = Date.now() + VERIFY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const health = await this.bridge.getRuntimeHealth();
      if (health?.haVersion !== version) throw Error('ha_runtime_candidate_version_mismatch');
      const states = new Map((health.entries ?? []).map((entry) => [entry.entryId, entry.state]));
      if (expected.every((id) => states.get(id) === 'loaded')) return;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 2_000));
    }
    throw Error('ha_runtime_entries_not_healthy');
  }

  private async recoverInterruptedUpdate(): Promise<void> {
    const operation = await this.activeOperation();
    if (!operation) return;
    const current = await this.environments.inspectActive();
    if (current.version !== operation.targetVersion) {
      await this.finishOperation(
        operation.operationId,
        'interrupted',
        'ha_runtime_update_interrupted',
      );
      this.pruneRuntimes([current.version, operation.previousVersion]);
      return;
    }
    let releaseMaintenance: (() => void) | undefined;
    try {
      releaseMaintenance = await this.bridge.runtimeMaintenance.begin();
      const health = await this.bridge.getRuntimeHealth();
      if (!health) throw Error('ha_runtime_unavailable');
      await this.verifyCandidate(health, operation.targetVersion, operation);
      await this.finishOperation(operation.operationId, 'completed', null);
      this.pruneRuntimes([operation.targetVersion, operation.previousVersion]);
    } catch {
      await this.updateOperation(operation.operationId, { phase: 'rolling_back' });
      try {
        const previous = await this.environments.resolvePython(operation.previousVersion);
        await this.environments.restoreActiveVersion(operation.previousVersion);
        const restored = await this.bridge.restartRuntimeForUpdate(previous);
        if (restored.haVersion !== operation.previousVersion)
          throw Error('ha_runtime_rollback_failed');
        await this.verifyCandidate(restored, operation.previousVersion, operation);
        await this.finishOperation(
          operation.operationId,
          'failed',
          'ha_runtime_update_rolled_back',
        );
        this.pruneRuntimes([operation.previousVersion]);
      } catch {
        await this.finishOperation(operation.operationId, 'failed', 'ha_runtime_rollback_failed');
      }
    } finally {
      releaseMaintenance?.();
    }
  }

  private async activeOperation(): Promise<HaRuntimeUpdateRow | undefined> {
    const operation = await this.transactions.read((manager) =>
      manager.findOneBy(HaRuntimeUpdateEntity, { activeKey: this.activeKey }),
    );
    return operation ?? undefined;
  }

  private async updateOperation(
    operationId: string,
    patch: Partial<Pick<HaRuntimeUpdateRow, 'phase' | 'errorCode' | 'status' | 'activeKey'>>,
  ): Promise<void> {
    await this.transactions.run(async (manager) => {
      const current = await manager.findOneBy(HaRuntimeUpdateEntity, {
        operationId,
        ownerHubId: this.ownerHubId,
      });
      if (!current) throw Error('ha_runtime_operation_missing');
      await manager.save(HaRuntimeUpdateEntity, {
        ...current,
        ...patch,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      });
    });
  }

  private async finishOperation(
    operationId: string,
    status: Exclude<HaRuntimeUpdateStatus, 'running'>,
    errorCode: string | null,
  ): Promise<void> {
    await this.updateOperation(operationId, { status, errorCode, activeKey: null });
  }

  private parseEntryIds(value: string): string[] {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [];
    } catch {
      return [];
    }
  }

  private pruneRuntimes(keepVersions: readonly string[]): void {
    try {
      this.environments.pruneInactive(keepVersions);
    } catch {
      this.logger.warn('Could not remove unused Home Assistant Core runtimes.');
    }
  }

  private toPublicOperation(row: HaRuntimeUpdateRow): HaRuntimeUpdateOperation {
    return {
      operationId: row.operationId,
      targetVersion: row.targetVersion,
      previousVersion: row.previousVersion,
      status: row.status,
      phase: row.phase,
      ...(row.errorCode ? { errorCode: row.errorCode } : {}),
      revision: row.revision,
      startedAt: row.startedAt,
      updatedAt: row.updatedAt,
    };
  }
}
