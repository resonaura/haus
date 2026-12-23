/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CapabilityManifest, CapabilityNegotiator } from '@haus/core/capabilities';
import { HomeCache, type HomeCacheStore } from '@haus/core/hub';
import type { HostMediaManagementPort } from '@haus/core/media';
import { OPTIMISTIC_TIMEOUT_NOTICE } from '@haus/core/optimistic';
import {
  PreferenceSync,
  decodeSharedPreferences,
  defaults,
  sanitizePreferences,
  sharedPreferences,
  type Preferences,
} from '@haus/core/preferences';
import type { AlertsTransport, ServersManagementPort } from '@haus/core/transport';
import { decodeHaSnapshot, extractHaStateChangedDelta } from '@haus/ha/snapshot';
import type { HausAction, Snapshot } from '@haus/ha/types';
import { OptimisticHomeBridge } from '@haus/ha/ui/optimistic-bridge';
import { RegistryController } from '@haus/ha/ui/registry';
import {
  availableDeviceActions,
  updateFavorite,
  type DeviceIntent,
  type DeviceTarget,
} from '@haus/ha/view/home/actions';
import type { HubBrandIconsClient } from '@haus/host/hub/management/hub-brand-icons';
import type { NativeEvent } from '@haus/host/types';
import { CommandLedger, failedPhase } from './ledger.js';
import { HistoryShelf, type HistoryStore } from './history.js';
import type { LiveNotice } from './live.js';
import { runNotice, runsIn } from './runs.js';
import { FULL_RIGHTS, LOOK_ONLY, NOT_YOURS, sameRights, type HomeRights } from './rights.js';

const PREFERENCES_POLL_MS = 15_000;
/** Announcements that come without the data they are about. */
const READ_AGAIN = new Set(['devices', 'scenes', 'apps', 'home', 'people', 'sync']);

export interface HomeState {
  readonly snapshot: Snapshot | null;
  /** The snapshot is what this device remembers, not what the hub says now. */
  readonly cached: boolean;
  readonly preferences: Preferences;
  readonly preferenceStatus: 'syncing' | 'synced' | 'offline';
  readonly offline: boolean;
  readonly error: string | null;
  /** What the hub says it can do. Unknown for Home Assistant and for a hub from before it. */
  readonly capabilities?: CapabilityManifest;
  /** What the person may do here. The hub checks again, whatever this says. */
  readonly rights: HomeRights;
}

/** Icons of brands and plugins as the hub serves them. */
export interface HomeIcons {
  readonly resolveTile: HubBrandIconsClient['resolveTile'];
  readonly resolveSource: HubBrandIconsClient['resolve'];
  subscribeInvalidation(listener: (revision?: string) => void): () => void;
}

/** Where a home lives: a Haus Hub, or a Home Assistant this device talks to directly. */
export interface HomeSource {
  /** Reads the home. `force` also reads what rarely changes, such as rooms and names. */
  refresh(force?: boolean): Promise<void>;
  current(): Snapshot | undefined;
  /** Without this the person may do everything that the server lets happen. */
  rights?(): HomeRights;
  request<T = unknown>(message: Record<string, unknown>): Promise<T>;
  management(input: unknown): Promise<unknown>;
  readPreferences(): Promise<unknown>;
  writePreferences(baseRevision: string, patch: Record<string, unknown>): Promise<unknown>;
  applyLiveStateChanges?(changes: Record<string, Record<string, unknown>>): void;
  /** Forgets the home and drops answers that are still on their way. */
  reset(): void;
  readonly icons?: HubBrandIconsClient;
  readonly servers?: ServersManagementPort;
}

export interface HomeSourcePorts {
  readonly emit: (event: NativeEvent) => void;
  readonly homeCache: HomeCache;
}

export interface HomeControllerOptions {
  readonly source: (ports: HomeSourcePorts) => HomeSource;
  /** Names the home in what this device remembers about it. */
  readonly scope: string;
  readonly cache?: HomeCacheStore;
  /** Where the history that was seen is kept. */
  readonly history?: HistoryStore;
  readonly preferences?: Preferences;
  readonly describeError: (error: unknown, fallback: string) => string;
  readonly capabilities?: Pick<CapabilityNegotiator, 'manifest' | 'subscribe'>;
  /** Sends what this device plays to the speakers of the home, where a platform can. */
  readonly startSystemAudio?: HostMediaManagementPort['startSystemAudio'];
}

const initialState = (preferences: Preferences | undefined): HomeState => ({
  snapshot: null,
  cached: false,
  preferences: preferences ?? defaults,
  preferenceStatus: 'offline',
  offline: false,
  error: null,
  rights: FULL_RIGHTS,
});

/**
 * One signed-in home: what to show, what a person may do and how it went. Sockets,
 * credentials and storage come from the platform, so a browser and a phone behave the same.
 */
export class HomeController {
  readonly commands = new CommandLedger();
  readonly registry: RegistryController;
  readonly alertsTransport: AlertsTransport;
  readonly managementPort: HostMediaManagementPort;
  readonly serversPort?: ServersManagementPort;
  readonly brandIcons?: HomeIcons;

  private readonly home: HomeSource;
  private readonly cache: HomeCache;
  private readonly history: HistoryShelf;
  private readonly optimistic: OptimisticHomeBridge;
  private readonly listeners = new Set<() => void>();
  private readonly iconListeners = new Set<(revision?: string) => void>();
  private preferenceSync?: PreferenceSync;
  private preferenceTimer?: ReturnType<typeof setInterval>;
  private generation = 0;
  private disposed = false;
  private readonly stopCapabilities?: () => void;
  private state: HomeState;

  constructor(private readonly options: HomeControllerOptions) {
    const { capabilities } = options;
    this.state = {
      ...initialState(options.preferences),
      ...(capabilities?.manifest ? { capabilities: capabilities.manifest } : {}),
    };
    this.stopCapabilities = capabilities?.subscribe((manifest) =>
      this.update({ capabilities: manifest }),
    );
    this.history = new HistoryShelf(options.history);
    this.cache = new HomeCache(options.cache ?? {}, () => options.scope);
    this.home = options.source({ emit: (event) => this.onEvent(event), homeCache: this.cache });
    this.state = { ...this.state, rights: this.home.rights?.() ?? FULL_RIGHTS };
    this.optimistic = new OptimisticHomeBridge({
      send: (action) => this.send(action),
      onProjectedSnapshot: (snapshot) => this.show(snapshot),
      onNotice: (message) => {
        if (message === OPTIMISTIC_TIMEOUT_NOTICE) this.settle('timed-out');
        this.update({ error: message });
      },
    });
    this.registry = new RegistryController({
      snapshot: () => {
        const current = this.optimistic.confirmed ?? this.state.snapshot;
        if (!current) throw new Error('Home is still loading.');
        return current;
      },
      context: () => ({
        mode: 'live',
        generation: this.generation,
        status: this.connected ? 'connected' : 'disconnected',
      }),
      commit: (mutate) => {
        const current = this.optimistic.confirmed ?? this.state.snapshot;
        if (current) this.commit(mutate(current));
      },
      request: this.requestRpc,
    });
    const connected = () => this.connected;
    this.alertsTransport = {
      get connected() {
        return connected();
      },
      supportsPairingRequests: true,
      reportNotificationLoadError: false,
      request: this.requestRpc,
      management: (input) => this.management(input),
    };
    this.managementPort = {
      management: (input) => this.management(input),
      callService: (action) => this.requestRpc({ type: 'call_service', ...action }),
      startSystemAudio:
        options.startSystemAudio ??
        ((_route, onError) => {
          onError(new Error('System audio capture requires the Haus desktop app.'));
          return () => undefined;
        }),
    };
    const { icons, servers } = this.home;
    this.serversPort = servers;
    this.brandIcons = icons && {
      resolveTile: (kind, id, style, hint) => icons.resolveTile(kind, id, style, hint),
      resolveSource: (kind, id, dark, hint) => icons.resolve(kind, id, dark, hint),
      subscribeInvalidation: (listener) => {
        this.iconListeners.add(listener);
        return () => void this.iconListeners.delete(listener);
      },
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getSnapshot = (): HomeState => this.state;

  get connected(): boolean {
    return !this.disposed && !this.state.offline && !this.state.cached && !!this.state.snapshot;
  }

  private update(patch: Partial<HomeState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private show(snapshot: Snapshot | null): void {
    this.update({ snapshot });
    this.settle('confirmed');
  }

  private settle(phase: 'confirmed' | 'timed-out'): void {
    this.commands.observe(new Set(this.optimistic.project()?.pendingEntityIds), phase);
  }

  /** Shows the home as it was last seen, so there is something to look at before the hub answers. */
  async restore(): Promise<boolean> {
    const saved = await this.cache.load().catch(() => null);
    const snapshot = saved && decodeHaSnapshot(saved.snapshot);
    if (!snapshot || this.state.snapshot || this.disposed) return false;
    this.update({ snapshot, cached: true, offline: true });
    return true;
  }

  /** Reads the home and starts to follow it. Throws when the hub cannot be read. */
  async open(): Promise<void> {
    const generation = (this.generation += 1);
    await this.home.refresh(true);
    if (generation !== this.generation || this.disposed) return;
    const snapshot = this.home.current();
    if (!snapshot) throw new Error('Could not load home state from the Hub.');
    this.commit(snapshot);
    this.home.icons?.probeVersion();
    this.startPreferenceSync();
    this.update({ offline: false, error: null });
  }

  /** The link to the hub went away or came back. Coming back reads everything again. */
  setOnline(online: boolean): void {
    if (!online) {
      if (!this.state.offline) this.update({ offline: true });
    } else if (this.state.offline) void this.refresh();
  }

  async refresh(force = true): Promise<void> {
    if (!this.preferenceSync) {
      await this.open().catch((error: unknown) => this.lost(error));
      return;
    }
    try {
      await this.home.refresh(force);
      const snapshot = this.home.current();
      if (snapshot) this.commit(snapshot);
      this.update({ offline: false, error: null });
      void this.preferenceSync?.sync();
    } catch (error) {
      this.lost(error);
    }
  }

  private lost(error: unknown): void {
    const reached = failedPhase(error) === 'rejected';
    this.update({
      ...(reached ? {} : { offline: true }),
      error: this.options.describeError(error, 'Could not refresh home state.'),
    });
  }

  /** Acts on what the hub's live channel said. The channel announces; most data is read after. */
  receive({ topic, registryChanged, stateChanges }: LiveNotice): void {
    if (registryChanged) return void this.refresh();
    if (stateChanges && Object.keys(stateChanges).length > 0)
      return this.home.applyLiveStateChanges?.(stateChanges);
    if (READ_AGAIN.has(topic)) void this.refresh(topic !== 'devices');
    else if (topic === 'preferences') this.syncPreferences();
  }

  syncPreferences = (): void => void this.preferenceSync?.sync();

  private commit(snapshot: Snapshot): void {
    const { scope } = this.options;
    const projected = this.optimistic.commitSnapshot(snapshot);
    const preferences = this.optimistic.mergeLightMemoryPreferences(scope, this.state.preferences);
    // A role can change while a home is open.
    const rights = this.home.rights?.() ?? FULL_RIGHTS;
    this.update({
      ...(preferences ? { preferences } : {}),
      ...(sameRights(rights, this.state.rights) ? {} : { rights }),
      cached: false,
    });
    this.show(projected);
  }

  private onEvent(event: NativeEvent): void {
    if (event.type === 'brand-icons-invalidated') {
      for (const listener of this.iconListeners) listener(event.version);
      return;
    }
    if (event.type !== 'ha-event') return;
    if (event.event.event_type === 'state_changed') {
      const delta = extractHaStateChangedDelta(event.event);
      if (delta) {
        const next = this.optimistic.applyDelta(delta);
        if (next && next !== 'ignored') {
          this.update({ offline: false, cached: false });
          this.show(next);
        }
        return;
      }
    }
    const next = this.home.current();
    if (next) this.commit(next);
  }

  private startPreferenceSync(): void {
    this.stopPreferenceSync();
    const sync = new PreferenceSync({
      local: () => sharedPreferences(this.state.preferences),
      apply: (patch) => {
        const preferences = sanitizePreferences({ ...this.state.preferences, ...patch });
        this.optimistic.hydrateLightMemory(this.options.scope, preferences);
        this.update({ preferences });
        if (this.optimistic.confirmed) this.show(this.optimistic.project());
      },
      read: async () => decodeSharedPreferences(await this.home.readPreferences()),
      write: async (revision, patch) =>
        decodeSharedPreferences(await this.home.writePreferences(revision, patch)),
      status: (preferenceStatus) => this.update({ preferenceStatus }),
      seedMissing: false,
    });
    this.preferenceSync = sync;
    void sync.sync();
    this.preferenceTimer = setInterval(() => {
      if (this.connected) void sync.sync();
    }, PREFERENCES_POLL_MS);
  }

  private stopPreferenceSync(): void {
    this.preferenceSync?.stop();
    this.preferenceSync = undefined;
    clearInterval(this.preferenceTimer);
  }

  requestRpc = <T = unknown>(message: Record<string, unknown>): Promise<T> =>
    this.home.request<T>(message);

  management = <T = unknown>(input: unknown): Promise<T> =>
    this.home.management(input) as Promise<T>;

  readStatistics = (message: Record<string, unknown>): Promise<unknown> =>
    this.history.read(
      message,
      this.connected ? this.requestRpc : undefined,
      new Set(this.reported?.states.map(({ entity_id }) => entity_id)),
    );

  applySceneEntities = (entities: Record<string, unknown>): Promise<void> =>
    this.run(
      [
        {
          domain: 'scene',
          service: 'apply',
          target: { entity_id: 'scene.preview' },
          service_data: { entities },
        },
      ],
      'Could not preview scene.',
    );

  /** The home as its devices report it, without what this device expects of its own commands. */
  get reported(): Snapshot | null {
    return this.optimistic.confirmed ?? this.state.snapshot;
  }

  /** Commands need a live hub. One that cannot be sent now is refused, never kept for later. */
  controlDevice = async (
    target: DeviceTarget,
    intent: DeviceIntent,
    value?: unknown,
  ): Promise<void> => {
    if (this.connected && !this.state.rights.control) return this.update({ error: LOOK_ONLY });
    await this.order(target, intent, value)?.done;
  };

  /**
   * The same for somebody who wants to know how it ends: `commands` follows it under these
   * numbers. Nothing where the home cannot do it now or the person may not.
   */
  order(
    target: DeviceTarget,
    intent: DeviceIntent,
    value?: unknown,
  ): { readonly ids: readonly number[]; readonly done: Promise<void> } | undefined {
    const { snapshot, rights } = this.state;
    if (!snapshot || !this.connected || !rights.control) return undefined;
    const actions = availableDeviceActions(snapshot, target, intent, value);
    return actions.length ? this.start(actions, 'Could not control that device.') : undefined;
  }

  private async send(action: HausAction): Promise<unknown> {
    const ids = this.commands.send(action.target.entity_id);
    try {
      const answer = await this.requestRpc({ type: 'call_service', ...action });
      const runs = runsIn(answer);
      for (const id of ids) this.commands.move(id, 'accepted', { runs });
      const notice = this.state.snapshot && runNotice(runs, this.state.snapshot);
      if (notice) this.update({ error: notice });
      return answer;
    } catch (error) {
      for (const id of ids) this.commands.move(id, failedPhase(error));
      throw error;
    }
  }

  private run(actions: readonly HausAction[], fallback: string): Promise<void> {
    return this.start(actions, fallback).done;
  }

  private start(actions: readonly HausAction[], fallback: string) {
    const ids = actions.map((action) => this.commands.open(action));
    return { ids, done: this.finish(actions, ids, fallback) };
  }

  private async finish(
    actions: readonly HausAction[],
    ids: readonly number[],
    fallback: string,
  ): Promise<void> {
    try {
      await this.optimistic.executeBatch(actions);
    } catch (error) {
      // After a failure the rest of a group is not sent.
      for (const id of ids) this.commands.cancel(id);
      const failed = failedPhase(error);
      this.update({
        error:
          failed === 'uncertain' || failed === 'timed-out'
            ? 'The Hub did not confirm that command. Check the device before trying again.'
            : this.options.describeError(error, fallback),
      });
    }
  }

  setFavorite = (id: string, favorite: boolean): void => {
    const { snapshot, preferences, rights } = this.state;
    if (!rights.personalize) return this.update({ error: NOT_YOURS });
    const next = snapshot && updateFavorite(snapshot, preferences, id, favorite);
    if (!next) return;
    this.update({ preferences: next });
    this.syncPreferences();
  };

  setTheme = (theme: Preferences['theme']): void =>
    this.update({ preferences: { ...this.state.preferences, theme } });

  setLightGrouping = (autoGroupLights: boolean): void => this.savePreferences({ autoGroupLights });

  resetSeparatedLightGroups = (): void => this.savePreferences({ disabledLightGroups: [] });

  savePreferences = (patch: Partial<Preferences>): void => {
    if (!this.state.rights.personalize) return this.update({ error: NOT_YOURS });
    this.update({
      preferences: sanitizePreferences({ ...this.state.preferences, ...patch }),
    });
    this.syncPreferences();
  };

  /** Saves the home as it is now, before the system may stop the app. */
  remember = (): Promise<void> => this.cache.flush();

  dismissError = (): void => this.update({ error: null });

  dispose(): void {
    this.generation += 1;
    this.commands.abandon();
    this.stopPreferenceSync();
    this.stopCapabilities?.();
    this.optimistic.dispose();
    this.home.reset();
    this.history.close();
    this.cache.reset();
    this.home.icons?.clear();
    this.disposed = true;
    this.listeners.clear();
    this.iconListeners.clear();
  }
}
