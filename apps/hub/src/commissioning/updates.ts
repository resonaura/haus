/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { join, resolve } from 'node:path';
import {
  HacsUpdateManager,
  PluginInstaller,
  type HacsBatchUpdateResult,
  type HacsRuntimeHooks,
  type HacsUpdateOperation,
} from '@haus/kitsune';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../home/home.service.js';
import { HubIntegrationEntryService } from './entries.js';
import { HaFlowBridgeService } from './ha-flow/bridge.service.js';
import { resolveHaDataDir } from './ha-flow/helpers.js';
import { CommissioningService } from './service.js';
import {
  collectInstalledAppUpdates,
  collectInstalledNpmPluginUpdates,
  syncUpstreamAddonCatalogVersion,
} from './updates/addon-upstream.js';
import { collectDeviceFirmwareUpdates } from './updates/device-firmware.js';
import { collectInstalledHacsUpdates, syncHacsCatalogEntries } from './updates/hacs-sync.js';
import { collectHaCatalogUpdate } from './updates/ha-catalog-item.js';
import { buildHacsRuntimeHooks } from './updates/hacs-hooks.js';
import { collectHaRuntimeUpdate } from './updates/ha-runtime-item.js';
import { HaRuntimeUpdatesService, type HaRuntimeUpdateOperation } from './updates/ha-runtime.js';
import { DevNanoUpdates, type NanoOperation } from './updates/nano.js';
import { UpdateMutationGate } from './updates/mutation-gate.js';
import type { UnifiedUpdateItem, UnifiedUpdatesResponse } from './updates/types.js';
export type { UpdateCategory, UnifiedUpdateItem, UnifiedUpdatesResponse } from './updates/types.js';

const UPDATE_CACHE_TTL_MS = 10 * 60_000;
const NETWORK_TIMEOUT_MS = 2_500;

@Injectable()
export class HubUpdatesService implements OnModuleInit, OnModuleDestroy {
  private cache?: {
    expiresAt: number;
    catalogVersion: string;
    payload: UnifiedUpdatesResponse;
  };
  private inFlight?: Promise<UnifiedUpdatesResponse>;
  private readonly nano = new DevNanoUpdates();
  private readonly installing = new Set<string>();
  private fetchImpl: typeof fetch = fetch;
  private hacsManager?: HacsUpdateManager;
  private hacsInitialized = false;
  private customHacsHooks: Partial<HacsRuntimeHooks> = {};
  private readonly syncedHacsAppIds = new Set<string>();
  private readonly updateMutationGate = new UpdateMutationGate();

  constructor(
    private readonly commissioning: CommissioningService,
    private readonly entries: HubIntegrationEntryService,
    @Optional()
    @Inject(STANDALONE_HOME_SERVICE)
    private readonly homeService?: StandaloneHomeService,
    @Optional()
    @Inject(HaFlowBridgeService)
    private readonly haFlowBridge?: HaFlowBridgeService,
    @Optional()
    @Inject(HaRuntimeUpdatesService)
    private readonly haRuntimeUpdates?: HaRuntimeUpdatesService,
  ) {}

  onModuleInit(): void {
    if (process.env.VITEST || process.env.NODE_ENV === 'test') return;
    this.hacs.defaultCatalog.startBackgroundSync(() => {
      void this.syncHacsIntoAppCatalog().catch(() => undefined);
    });
  }

  onModuleDestroy(): void {
    this.hacsManager?.defaultCatalog.stopBackgroundSync();
  }

  async syncHacsIntoAppCatalog(): Promise<number> {
    const appCatalog = this.homeService?.appManager?.catalog;
    if (!appCatalog) return 0;
    return syncHacsCatalogEntries({
      hacs: this.hacs,
      entries: this.entries,
      appCatalog,
      trackedAppIds: this.syncedHacsAppIds,
    });
  }

  setFetchForTesting(fetchFn: typeof fetch): void {
    this.fetchImpl = fetchFn;
    this.hacsManager?.setFetchForTesting(fetchFn);
  }

  setHacsHooksForTesting(hooks: Partial<HacsRuntimeHooks>): void {
    this.customHacsHooks = { ...this.customHacsHooks, ...hooks };
    this.hacsManager?.setHooks(this.hacsHooks());
  }

  private getDataDirectory(): string {
    return resolve(process.env.HAUS_DATA_DIR ?? process.env.HAUS_DATA ?? '/data');
  }

  private hacsHooks(): HacsRuntimeHooks {
    return buildHacsRuntimeHooks({
      custom: this.customHacsHooks,
      commissioning: this.commissioning,
      entries: this.entries,
      bridge: this.haFlowBridge,
    });
  }

  private get hacs(): HacsUpdateManager {
    if (!this.hacsManager) {
      const haDir = resolveHaDataDir();
      this.hacsManager = new HacsUpdateManager({
        storageDir: join(haDir, 'hacs'),
        customComponentsDir: join(haDir, 'config', 'custom_components'),
        fetchFn: this.fetchImpl,
        networkTimeoutMs: NETWORK_TIMEOUT_MS,
        hooks: this.hacsHooks(),
      });
      this.hacsManager.setOnCatalogChanged(async () => {
        await this.syncHacsIntoAppCatalog().catch(() => undefined);
      });
    }
    return this.hacsManager;
  }

  private async ensureHacsInitialized(): Promise<void> {
    if (this.hacsInitialized) return;
    this.hacsInitialized = true;
    await this.hacs.recoverInterruptedOperations();
  }

  private async fetchJson(url: string): Promise<Record<string, unknown> | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Haus-Hub' },
        signal: controller.signal,
      });
      if (!res.ok) return undefined;
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  async listUpdates(forceRefresh = false): Promise<UnifiedUpdatesResponse> {
    return this.nano.merge(await this.listCached(forceRefresh));
  }

  private async listCached(forceRefresh: boolean): Promise<UnifiedUpdatesResponse> {
    const now = Date.now();
    const activeCatalogVersion = this.commissioning.catalog.getVersion();
    if (
      !forceRefresh &&
      this.cache &&
      now < this.cache.expiresAt &&
      this.cache.catalogVersion === activeCatalogVersion
    ) {
      return this.cache.payload;
    }

    if (!forceRefresh && this.inFlight) {
      return this.inFlight;
    }

    const job = this.computeUpdates(now, forceRefresh);
    if (!forceRefresh) {
      this.inFlight = job;
    }
    try {
      return await job;
    } finally {
      if (this.inFlight === job) this.inFlight = undefined;
    }
  }

  private async computeUpdates(
    now: number,
    forceRefresh: boolean,
  ): Promise<UnifiedUpdatesResponse> {
    const checkedAt = new Date(now).toISOString();

    const [catalogItems, runtimeItems, appItems, npmItems, hacsItems] = await Promise.all([
      collectHaCatalogUpdate(this.commissioning, this.installing, checkedAt),
      collectHaRuntimeUpdate(this.haRuntimeUpdates, checkedAt),

      // 2. Installed Apps / Add-ons / Homebridge catalog apps
      (async (): Promise<UnifiedUpdateItem[]> => {
        if (!this.homeService) return [];
        try {
          return await collectInstalledAppUpdates({
            homeService: this.homeService,
            fetchImpl: this.fetchImpl,
            installing: this.installing,
            checkedAt,
          });
        } catch {
          return [];
        }
      })(),

      // 3. Kitsune npm plugin receipts (Homebridge / Scrypted packages) — parallelized
      collectInstalledNpmPluginUpdates({
        dataDir: this.getDataDirectory(),
        fetchJson: (url) => this.fetchJson(url),
        installing: this.installing,
        checkedAt,
      }),

      // 4. Configured HACS / Custom Integration repositories
      (async (): Promise<UnifiedUpdateItem[]> => {
        await this.ensureHacsInitialized();
        return collectInstalledHacsUpdates({
          hacs: this.hacs,
          entries: this.entries,
          installing: this.installing,
          forceRefresh,
          checkedAt,
        });
      })(),
    ]);

    const firmwareItems = collectDeviceFirmwareUpdates({
      homeService: this.homeService,
      installing: this.installing,
      checkedAt,
    });
    const coreUpdateActive = runtimeItems.some((item) => item.inProgress);
    const safeHacsItems = coreUpdateActive
      ? hacsItems.map((item) => ({
          ...item,
          canInstall: false,
          releaseSummary: 'Wait for the Home Assistant Core update to finish.',
        }))
      : hacsItems;
    const safeRuntimeItems = this.hasActiveHacsMutation()
      ? runtimeItems.map((item) => ({
          ...item,
          canInstall: false,
          releaseSummary: 'Wait for the active custom integration update to finish.',
        }))
      : runtimeItems;

    const seenIds = new Set<string>();
    const items: UnifiedUpdateItem[] = [];
    for (const group of [
      catalogItems,
      safeRuntimeItems,
      appItems,
      npmItems,
      safeHacsItems,
      firmwareItems,
    ]) {
      for (const item of group) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        items.push(item);
      }
    }

    const sorted = [...items].sort((a, b) => Number(b.updateAvailable) - Number(a.updateAvailable));
    const payload: UnifiedUpdatesResponse = {
      checkedAt,
      total: sorted.length,
      availableCount: sorted.filter((i) => i.updateAvailable).length,
      items: sorted,
    };
    this.cache = {
      expiresAt: now + UPDATE_CACHE_TTL_MS,
      catalogVersion: this.commissioning.catalog.getVersion(),
      payload,
    };
    return payload;
  }

  async installUpdate(
    id: string,
    actorId = 'hub',
    options: {
      readonly version?: string;
      readonly expectedDigest?: string;
      readonly admin?: boolean;
      readonly activate?: boolean;
    } = {},
  ): Promise<{
    readonly status: string;
    readonly id: string;
    readonly version?: string;
    readonly error?: string;
    readonly operation?: HacsUpdateOperation;
    readonly runtimeOperation?: HaRuntimeUpdateOperation;
    readonly nanoOperation?: NanoOperation;
  }> {
    if (id.startsWith('nano:')) {
      if (
        !options.admin ||
        options.version !== undefined ||
        options.activate !== undefined ||
        options.expectedDigest !== undefined
      )
        return { status: 'unsupported', id };
      try {
        return { status: 'accepted', id, nanoOperation: await this.nano.install(id) };
      } catch {
        return { status: 'error', id, error: 'nano_update_unavailable' };
      }
    }
    const releaseMutation =
      id === 'runtime:ha-core'
        ? this.updateMutationGate.acquire('ha-core')
        : id.startsWith('hacs:')
          ? this.updateMutationGate.acquire('hacs')
          : undefined;
    this.installing.add(id);
    this.cache = undefined;
    try {
      if (id === 'catalog:ha-integrations') {
        const updated = await this.commissioning.refreshCatalog();
        return { status: 'updated', id, version: updated.getVersion() };
      }
      if (id === 'runtime:ha-core' && this.haRuntimeUpdates) {
        await this.ensureHacsInitialized();
        if (this.hasActiveHacsMutation()) throw Error('hacs_runtime_update_in_progress');
        const info = await this.haRuntimeUpdates.getUpdateInfo();
        const operation = await this.haRuntimeUpdates.startUpdate(
          options.version ?? info.latestVersion,
        );
        this.cache = undefined;
        return {
          status: operation.status === 'running' ? 'started' : operation.status,
          id,
          version: operation.targetVersion,
          runtimeOperation: operation,
        };
      }
      if (id.startsWith('app:') && this.homeService) {
        const appId = id.slice('app:'.length);
        await syncUpstreamAddonCatalogVersion(
          this.homeService.getAppCatalogEntry(appId),
          this.homeService.appManager?.catalog,
          this.fetchImpl,
        );
        const result = await this.homeService.updateApp(actorId, appId);
        const updatedVersion =
          result.status === 'ok' &&
          result.data &&
          typeof result.data === 'object' &&
          'version' in result.data &&
          typeof (result.data as { version?: unknown }).version === 'string'
            ? (result.data as { version: string }).version
            : undefined;
        return {
          status: result.status,
          id,
          ...(updatedVersion ? { version: updatedVersion } : {}),
          error: result.status === 'error' ? result.reason : undefined,
        };
      }
      if (id.startsWith('npm:')) {
        const pkg = id.slice('npm:'.length);
        const installer = new PluginInstaller(this.getDataDirectory(), this.fetchImpl);
        const installed = await installer.install(pkg, 'latest');
        return { status: 'updated', id, version: installed.version };
      }
      if (id.startsWith('device-update:') && this.homeService) {
        const endpointId = id.slice('device-update:'.length);
        await this.homeService.executeDeviceCommand(
          endpointId,
          'update',
          'install',
          options.version ? { version: options.version } : undefined,
        );
        return { status: 'updated', id, ...(options.version ? { version: options.version } : {}) };
      }
      if (id.startsWith('hacs:')) {
        if (await this.haRuntimeUpdates?.hasActiveUpdate())
          throw Error('ha_runtime_update_in_progress');
        await this.ensureHacsInitialized();
        const entries = await this.entries.listEntries();
        const configuredEntries = entries.map((e) => ({ domain: e.domain, version: e.version }));
        try {
          const op = await this.hacs.installUpdate(id, {
            version: options.version,
            expectedDigest: options.expectedDigest,
            activate: options.activate,
            configuredEntries,
          });
          this.cache = undefined;
          return {
            status: op.phase === 'downloaded_not_activated' ? 'pending_restart' : 'updated',
            id: op.targetId,
            version: op.targetVersion,
            operation: op,
          };
        } catch (err: unknown) {
          this.cache = undefined;
          const message = err instanceof Error ? err.message : String(err);
          const clean = id.slice('hacs:'.length);
          const latestOp = [...this.hacs.listOperations()]
            .reverse()
            .find((o) => o.targetId === id || o.repositoryId === clean || o.domain === clean);
          return {
            status: 'error',
            id,
            error: message,
            ...(latestOp ? { operation: latestOp } : {}),
          };
        }
      }
      return { status: 'unsupported', id, error: 'update_install_not_supported' };
    } finally {
      this.installing.delete(id);
      releaseMutation?.();
    }
  }

  async installBatch(ids: readonly string[]): Promise<HacsBatchUpdateResult> {
    if (ids.some((id) => id.startsWith('nano:')))
      throw Error('nano_update_requires_explicit_install');
    if (ids.includes('runtime:ha-core')) throw Error('ha_runtime_update_requires_explicit_install');
    const releaseMutation = this.updateMutationGate.acquire('hacs');
    try {
      if (await this.haRuntimeUpdates?.hasActiveUpdate())
        throw Error('ha_runtime_update_in_progress');
      await this.ensureHacsInitialized();
      const entries = await this.entries.listEntries();
      const configuredEntries = entries.map((e) => ({ domain: e.domain, version: e.version }));
      const res = await this.hacs.installBatch(ids, { configuredEntries });
      this.cache = undefined;
      return res;
    } finally {
      releaseMutation();
    }
  }

  async listOperations(): Promise<readonly (HacsUpdateOperation | HaRuntimeUpdateOperation)[]> {
    await this.ensureHacsInitialized();
    const [hacs, runtime] = await Promise.all([
      Promise.resolve(this.hacs.listOperations()),
      this.haRuntimeUpdates?.listOperations() ?? Promise.resolve([]),
    ]);
    return [...hacs, ...runtime];
  }

  async getOperation(
    operationId: string,
  ): Promise<HacsUpdateOperation | HaRuntimeUpdateOperation | NanoOperation | undefined> {
    if (operationId.startsWith('nano:')) return this.nano.operation(operationId);
    await this.ensureHacsInitialized();
    const runtimeOperation = await this.haRuntimeUpdates?.getOperation(operationId);
    return runtimeOperation ?? this.hacs.getOperation(operationId);
  }

  async handleHacsCommand(command: Record<string, unknown>): Promise<unknown> {
    const mutatesRuntime = ['hacs/repository/download', 'hacs/repository/remove'].includes(
      String(command.type ?? ''),
    );
    const releaseMutation = mutatesRuntime ? this.updateMutationGate.acquire('hacs') : undefined;
    try {
      if (mutatesRuntime && (await this.haRuntimeUpdates?.hasActiveUpdate()))
        throw Error('ha_runtime_update_in_progress');
      await this.ensureHacsInitialized();
      const entries = await this.entries.listEntries();
      const configuredEntries = entries.map((e) => ({ domain: e.domain, version: e.version }));
      const result = await this.hacs.handleHacsCommand(command, configuredEntries);
      this.cache = undefined;
      return result;
    } finally {
      releaseMutation?.();
    }
  }

  private hasActiveHacsMutation(): boolean {
    return this.hacs
      .listOperations()
      .some((operation) =>
        ['review', 'prepare', 'download', 'activate', 'verify'].includes(operation.phase),
      );
  }
}
