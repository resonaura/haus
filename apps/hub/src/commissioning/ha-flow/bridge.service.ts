/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { join } from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ExternalFlowProgressEntry, FlowInitOptions, IntegrationFlowStep } from '@haus/core';
import { HaConfigFlowBridge } from '@haus/ha/node/flow-bridge';
import {
  HaFlowRuntime,
  type HaEntryImport,
  type HaFlowHealth,
  type HaSyncCredentialInput,
} from '@haus/kitsune';
import { STANDALONE_HOME_SERVICE, type StandaloneHomeService } from '../../home/home.service.js';
import { HUB_DATA_DIRECTORY } from '../../cluster/crypto/master-key.js';
import { ClusterLeaseService } from '../../cluster/coordination/leases.js';
import { ClusterSyncService } from '../../cluster/sync/service.js';
import { CATALOG_TRANSACTIONS } from '../../storage/storage.module.js';
import type { Transactions } from '../../storage/transactions.js';
import { HubNetworkCredentialService } from '../credentials.service.js';
import { HubIntegrationEntryService, type PersistedIntegrationEntry } from '../entries.js';
import { CommissioningService } from '../service.js';
import { HaClusterIntegrationSync } from './cluster-sync.js';
import { HaIntegrationEntities } from './entities.js';
import { HaEntryImporter } from './entry-importer.js';
import { createHaFlowRuntime } from './runtime-factory.js';
import { HaFlowRuntimeMaintenance } from './runtime-maintenance.js';
import { syncHaFlowState } from './state-sync.js';
import { HaFlowEntryLifecycle } from './entry-lifecycle.js';
import { HaFlowActions } from './flow-actions.js';
import { createHaSyncBindings } from './bindings.js';
import { countPythonEntries, HaFlowIdlePolicy, resolveIdleMs } from './idle.js';
import {
  getEntityImage,
  getHueSceneDiagnostics,
  getUpdateReleaseNotes,
  resolveHaTranslations,
  uploadRuntimeFile,
} from './runtime-operations.js';
import {
  EncryptedHaSecretsStore,
  resolveFrontendBase,
  resolveHaDataDir,
  persistRuntimeEntry,
  type StoredAppCredentialPublic,
} from './helpers.js';

type DiscoveryFlowEnsurer = (
  domain: string,
  candidateId: string,
) => Promise<IntegrationFlowStep | undefined>;

@Injectable()
export class HaFlowBridgeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(HaFlowBridgeService.name);
  private readonly secretsStore: EncryptedHaSecretsStore;
  private readonly clusterHaSync: HaClusterIntegrationSync;
  private runtime?: HaFlowRuntime;
  private bridge?: HaConfigFlowBridge;
  private activeOverlayDir?: string;
  private startPromise?: Promise<HaConfigFlowBridge | undefined>;
  private workerReady = false;
  private destroyed = false;
  readonly runtimeMaintenance: HaFlowRuntimeMaintenance;
  private discoveryFlowEnsurer?: DiscoveryFlowEnsurer;
  private readonly entities: HaIntegrationEntities;
  private readonly entryImporter: HaEntryImporter;
  private readonly entryLifecycle: HaFlowEntryLifecycle;
  private readonly flowActions: HaFlowActions;
  private readonly idlePolicy: HaFlowIdlePolicy;
  private lastUsedAt = Date.now();

  constructor(
    private readonly commissioning: CommissioningService,
    private readonly entriesService: HubIntegrationEntryService,
    @Optional()
    @Inject(STANDALONE_HOME_SERVICE)
    private readonly homeService?: StandaloneHomeService,
    @Optional()
    @Inject(CATALOG_TRANSACTIONS)
    transactions?: Transactions,
    @Optional()
    @Inject(HUB_DATA_DIRECTORY)
    dataDir?: string,
    @Optional()
    @Inject(ClusterLeaseService)
    clusterLeases?: ClusterLeaseService,
    @Optional()
    @Inject(ClusterSyncService)
    clusterSync?: ClusterSyncService,
    @Optional()
    @Inject(HubNetworkCredentialService)
    private readonly networkCredentials?: HubNetworkCredentialService,
  ) {
    this.entities = new HaIntegrationEntities(
      homeService,
      async (id, state, reason) => {
        await this.entriesService.setEntryState(id, state, state === 'loaded' ? null : reason);
      },
      (entry) =>
        persistRuntimeEntry(entry, this.entriesService, this.secretsStore, (step, source) =>
          this.persistCompletedStep(step, source),
        ),
      async () => this.ensureStarted(),
    );
    this.secretsStore = new EncryptedHaSecretsStore(transactions, dataDir);
    this.entryImporter = new HaEntryImporter(entriesService, this.secretsStore, homeService, {
      ensureStarted: () => this.ensureStarted(true),
      getRuntime: () => this.runtime,
      supportsDomain: (domain) => Boolean(this.bridge?.supportsDomain(domain)),
      persist: (step, source) => this.persistCompletedStep(step, source),
      syncAllState: () => this.syncAllStateInternal(),
      cancelPendingSync: () => this.entryLifecycle.cancelPendingSync(),
    });
    this.clusterHaSync = new HaClusterIntegrationSync(clusterLeases, clusterSync);
    this.runtimeMaintenance = new HaFlowRuntimeMaintenance(async () => {
      return (await this.runtime?.listProgressFlows())?.flows.length ?? 0;
    });
    this.flowActions = new HaFlowActions({
      maintenance: this.runtimeMaintenance,
      ensureStarted: () => this.ensureStarted(true),
      isDestroyed: () => this.destroyed,
      completeExternal: (input) => this.commissioning.flows.completeExternalFlow(input),
      persist: (step, source) => this.persistCompletedStep(step, source),
    });
    this.entryLifecycle = new HaFlowEntryLifecycle({
      entries: this.entriesService,
      secrets: this.secretsStore,
      entities: this.entities,
      cluster: this.clusterHaSync,
      maintenance: this.runtimeMaintenance,
      getRuntime: () => this.runtime,
      hasBridge: () => Boolean(this.bridge),
      syncAllState: () => this.syncAllState(),
      logger: this.logger,
    });
    this.idlePolicy = new HaFlowIdlePolicy(
      {
        running: () => Boolean(this.runtime?.isRunning()),
        pythonEntries: () => countPythonEntries(this.entriesService),
        busy: async () =>
          this.runtimeMaintenance.busy ||
          ((await this.runtime?.listProgressFlows().catch(() => undefined))?.flows.length ?? 1) > 0,
        lastUsedAt: () => Math.max(this.lastUsedAt, this.runtimeMaintenance.lastUsedAt),
        stop: () => this.stopIdleRuntime(),
      },
      resolveIdleMs(),
    );
    this.wireHooks();
  }

  /** Passive discovery may start the worker only if it runs anyway or entries need it (§10.2). */
  async isRuntimeWanted(): Promise<boolean> {
    return (
      Boolean(this.runtime?.isRunning()) || (await countPythonEntries(this.entriesService)) > 0
    );
  }

  private async stopIdleRuntime(): Promise<void> {
    if (this.destroyed || this.runtimeMaintenance.busy) return;
    this.logger.log('Stopping the idle HA flow worker: no Python-backed integration needs it.');
    const disposed = this.initBridgeSyncOnly();
    this.startPromise = undefined;
    this.workerReady = false;
    await disposed;
  }

  private getSyncBindings() {
    return createHaSyncBindings({
      entries: this.entriesService,
      entities: this.entities,
      home: this.homeService,
      runtime: () => this.runtime,
      syncAllState: () => this.syncAllState(),
    });
  }

  private wireHooks(): void {
    this.clusterHaSync.attach(this.getSyncBindings(), (action) =>
      this.runtimeMaintenance.runWhenAvailable(action),
    );
    this.networkCredentials?.onCredentialChange((resourceId) => {
      this.clusterHaSync.scheduleSync('credential', resourceId);
    });
    this.commissioning.setHaCatalogRefreshHook(async () => {
      await this.handleCatalogUpdated();
    });
    this.entryLifecycle.register();
    void this.initBridgeSyncOnly();
  }

  private createBridge(
    runtime: HaFlowRuntime,
    ensureReady?: () => Promise<void>,
  ): HaConfigFlowBridge {
    return new HaConfigFlowBridge(runtime, this.commissioning.catalog, {
      ensureReady,
      ensureEntrySynced: async () => {
        await this.syncAllStateInternal({ skipEntitySync: true });
      },
      withRuntimeUse: (action) => this.runtimeMaintenance.run(action),
      ensureDiscoveryFlow: (domain, candidateId) =>
        this.discoveryFlowEnsurer?.(domain, candidateId) ?? Promise.resolve(undefined),
    });
  }

  /** Installs a fresh, not yet started runtime; resolves once the replaced worker has exited. */
  private initBridgeSyncOnly(pythonBin?: string): Promise<void> {
    const previous = this.runtime;
    const rt = this.createRuntime(pythonBin);
    this.runtime = rt;
    this.entryImporter.reset();
    this.bridge = this.createBridge(rt, async () => {
      if (this.runtimeMaintenance.isActive) throw new Error('ha_runtime_update_in_progress');
      if (!(await this.ensureStarted())) throw new Error('ha_flow_runtime_unavailable');
    });
    this.commissioning.flows.setExternalRuntime(this.bridge);
    // A replaced runtime must never keep its Python worker alive (it would be orphaned).
    return previous && previous !== rt
      ? previous.dispose().catch(() => undefined)
      : Promise.resolve();
  }

  private createRuntime(pythonBin?: string): HaFlowRuntime {
    const overlayDir = this.commissioning.catalog.getComponentsOverlayDir();
    this.activeOverlayDir = overlayDir;
    const baseDir = resolveHaDataDir();
    return createHaFlowRuntime({
      pythonBin,
      configDir: join(baseDir, 'config'),
      depsDir: join(baseDir, 'deps'),
      frontendBase: resolveFrontendBase(),
      componentsOverlayDir: overlayDir,
      logger: this.logger,
    });
  }

  onModuleInit(): void {
    if (
      process.env.HAUS_DISABLE_HA_FLOW === '1' ||
      process.env.VITEST ||
      process.env.NODE_ENV === 'test'
    )
      return;
    this.idlePolicy.start();
    // Warm the Python worker only when persisted entries run in it; otherwise start on demand.
    void countPythonEntries(this.entriesService)
      .then((count) => (count > 0 ? this.ensureStarted() : undefined))
      .catch((err: unknown) => {
        if (!this.destroyed) {
          this.logger.warn(
            `HA flow host background warmup unavailable: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    this.idlePolicy.stop();
    this.entryLifecycle.dispose();
    await this.entities.close();
    this.clusterHaSync.dispose();
    this.secretsStore.close();
    const rt = this.runtime;
    this.runtime = undefined;
    this.bridge = undefined;
    this.startPromise = undefined;
    if (rt) await rt.dispose().catch(() => undefined);
  }

  /** Allows commissioning tests to inject an isolated fake or custom HaFlowRuntime. */
  setRuntimeForTesting(runtime: HaFlowRuntime): HaConfigFlowBridge {
    const prev = this.runtime;
    if (prev && prev !== runtime) void prev.dispose().catch(() => undefined);
    this.runtime = runtime;
    this.startPromise = undefined;
    this.workerReady = false;
    this.entryImporter.reset();
    this.bridge = this.createBridge(runtime);
    this.commissioning.flows.setExternalRuntime(this.bridge);
    return this.bridge;
  }

  getBridge(): HaConfigFlowBridge | undefined {
    return this.bridge;
  }
  setDiscoveryFlowEnsurer(ensurer: DiscoveryFlowEnsurer): void {
    this.discoveryFlowEnsurer = ensurer;
  }
  async listApplicationCredentials(): Promise<readonly StoredAppCredentialPublic[]> {
    return this.secretsStore.listCredentialsPublic();
  }
  importEntry(input: HaEntryImport) {
    return this.runtimeMaintenance.run(() => this.entryImporter.importEntry(input));
  }

  async ensureStarted(maintenanceOperation = false): Promise<HaConfigFlowBridge | undefined> {
    if (this.destroyed || process.env.HAUS_DISABLE_HA_FLOW === '1') return undefined;
    this.lastUsedAt = Date.now();
    if (this.workerReady && !this.runtime?.isRunning()) {
      this.workerReady = false;
      this.startPromise = undefined;
      this.entryImporter.reset();
    }
    if (!this.startPromise) {
      const starting = this.performStart(maintenanceOperation).then(
        (bridge) => {
          if (this.startPromise === starting) this.workerReady = Boolean(bridge);
          return bridge;
        },
        (error: unknown) => {
          if (this.startPromise === starting) this.startPromise = undefined;
          throw error;
        },
      );
      this.startPromise = starting;
    }
    return this.startPromise;
  }

  private async performStart(
    maintenanceOperation = false,
  ): Promise<HaConfigFlowBridge | undefined> {
    if (this.destroyed) return undefined;
    if (!this.runtime || !this.bridge) {
      this.initBridgeSyncOnly();
    }
    const bridge = this.bridge;
    if (!bridge) return undefined;
    await this.secretsStore.ensureLoaded();
    if (this.destroyed) return undefined;
    await bridge.warmupHandlers();
    if (this.destroyed) return undefined;
    if (maintenanceOperation || this.runtimeMaintenance.isActive)
      await this.syncAllStateDuringMaintenance();
    else await this.syncAllState();
    return bridge;
  }

  async syncAllState(options?: { readonly skipEntitySync?: boolean }): Promise<void> {
    await this.runtimeMaintenance.runWhenAvailable(() => this.syncAllStateInternal(options));
  }

  private async syncAllStateDuringMaintenance(): Promise<void> {
    await this.syncAllStateInternal();
  }

  private async syncAllStateInternal(options?: {
    readonly skipEntitySync?: boolean;
  }): Promise<void> {
    return syncHaFlowState({
      runtime: this.runtime,
      destroyed: this.destroyed,
      ...options,
      entries: this.entriesService,
      secrets: this.secretsStore,
      cluster: this.clusterHaSync,
      bindings: this.getSyncBindings(),
      home: this.homeService,
      importer: this.entryImporter,
      entities: this.entities,
      logger: this.logger,
    });
  }
  async handleCatalogUpdated(): Promise<void> {
    const nextOverlay = this.commissioning.catalog.getComponentsOverlayDir();
    if (nextOverlay === this.activeOverlayDir && this.runtime) return;
    await this.restartRuntime().catch(() => undefined);
  }
  async getRuntimeHealth(): Promise<HaFlowHealth | undefined> {
    const bridge = await this.ensureStarted();
    if (!bridge || !this.runtime) return undefined;
    return this.runtime.health();
  }
  async restartRuntime(pythonBin?: string): Promise<HaFlowHealth> {
    return this.runtimeMaintenance.runWhenAvailable(() => this.restartRuntimeInternal(pythonBin));
  }

  async restartRuntimeForUpdate(pythonBin: string): Promise<HaFlowHealth> {
    this.runtimeMaintenance.assertActive();
    return this.restartRuntimeInternal(pythonBin);
  }

  private async restartRuntimeInternal(pythonBin?: string): Promise<HaFlowHealth> {
    if (this.destroyed) throw Error('ha_flow_runtime_stopped');
    const oldRuntime = this.runtime;
    this.runtime = undefined;
    this.startPromise = undefined;
    this.workerReady = false;
    if (oldRuntime) await oldRuntime.dispose().catch(() => undefined);
    if (this.destroyed || process.env.HAUS_DISABLE_HA_FLOW === '1')
      throw Error('ha_flow_runtime_disabled');
    await this.initBridgeSyncOnly(pythonBin);
    this.startPromise = undefined;
    this.workerReady = false;
    const bridge = await this.ensureStarted(true);
    const health = bridge ? await this.getRuntimeHealth() : undefined;
    if (!health) throw Error('ha_flow_runtime_unavailable');
    if (!health.ok) throw Error('ha_flow_runtime_unhealthy');
    return health;
  }
  async listProgressFlows(): Promise<readonly ExternalFlowProgressEntry[]> {
    const bridge = await this.ensureStarted().catch(() => this.bridge);
    return bridge ? await bridge.listProgressFlows().catch(() => []) : [];
  }
  getNativeDiscoveryDomains(): readonly string[] {
    const domains = this.commissioning.getMatcherRules().map((rule) => rule.domain);
    return Array.from(new Set(domains)).filter(
      (domain) => domain !== 'tuya' && this.bridge?.supportsDomain(domain),
    );
  }
  async getTranslations(
    category: string,
    integrations?: readonly string[],
  ): Promise<Readonly<Record<string, string>>> {
    return resolveHaTranslations({
      category,
      integrations,
      catalog: this.commissioning.catalog,
      runtime: this.runtime,
      ensureStarted: () => this.ensureStarted(),
    });
  }
  async triggerDiscovery(input: {
    readonly domain: string;
    readonly protocol: string;
    readonly info: Record<string, unknown>;
    readonly discoveryKey?: string;
  }): Promise<{ readonly outcome: string; readonly step?: IntegrationFlowStep } | undefined> {
    return this.flowActions.triggerDiscovery(input);
  }
  async completeExternalFlow(input: {
    readonly flowId?: string;
    readonly state?: unknown;
    readonly code?: string;
    readonly error?: string;
  }): Promise<IntegrationFlowStep> {
    return this.flowActions.completeExternal(input);
  }
  private readonly startFn = () => this.ensureStarted();
  private readonly runtimeFn = () => this.runtime;
  uploadFile(filename: string, content: Buffer) {
    return this.runtimeMaintenance.runWhenAvailable(() =>
      uploadRuntimeFile(filename, content, this.startFn, this.runtimeFn),
    );
  }
  getHueSceneDiagnostics(entryId: string) {
    return getHueSceneDiagnostics(entryId, this.startFn, this.runtimeFn);
  }
  getEntityImage(entityId: string) {
    return getEntityImage(entityId, this.startFn, this.runtimeFn);
  }
  getUpdateReleaseNotes(entityId: string) {
    return getUpdateReleaseNotes(entityId, this.startFn, this.runtimeFn);
  }
  async addApplicationCredential(input: HaSyncCredentialInput): Promise<StoredAppCredentialPublic> {
    return this.runtimeMaintenance.run(async () => {
      const stored = await this.secretsStore.saveCredential(input);
      this.clusterHaSync.scheduleSync('credential', `ha_app:${input.domain}`);
      if (this.runtime)
        await this.ensureStarted(true)
          .then(() => this.runtime?.addApplicationCredential(input))
          .catch(() => undefined);
      return stored;
    });
  }
  async removeApplicationCredential(domain: string): Promise<boolean> {
    return this.runtimeMaintenance.run(async () => {
      const removed = await this.secretsStore.deleteCredential(domain);
      if (removed) this.clusterHaSync.scheduleSync('credential', `ha_app:${domain}`);
      if (removed && this.bridge) await this.syncAllStateInternal().catch(() => undefined);
      return removed;
    });
  }
  async startFlowDirect(options: FlowInitOptions): Promise<IntegrationFlowStep> {
    await this.ensureStarted();
    return this.commissioning.startFlow(options);
  }
  async reloadCustomComponents(): Promise<readonly string[]> {
    this.runtimeMaintenance.assertAvailable();
    const bridge = await this.ensureStarted().catch(() => undefined);
    if (!bridge || this.destroyed) return [];
    return bridge.reloadCustomComponents();
  }
  private async persistCompletedStep(
    step: IntegrationFlowStep,
    source: string,
  ): Promise<PersistedIntegrationEntry | undefined> {
    const manifest = this.commissioning.catalog.getCatalog().getManifest(step.handler);
    return this.entriesService.recordFlowResult(step, source, manifest);
  }
}
