/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CapabilityNegotiator } from '@haus/core/capabilities';
import { isRecord } from '@haus/core/record';
import { SyncEngine, type SyncReplica, type SyncReplicaStore } from '@haus/core/sync';
import { HubLiveChannel, type LiveNotice, type OpenLiveSocket } from './hub-live.js';
import type { HubDevicePayload, HubRoomPayload, HubScenePayload } from './hub-projection.js';

export interface HubHomeData {
  readonly devices: readonly HubDevicePayload[];
  readonly states: Readonly<Record<string, Record<string, unknown>>>;
  readonly rooms: readonly HubRoomPayload[];
  readonly scenes: readonly HubScenePayload[];
}

/** GET a Hub path and return parsed JSON; throws `HTTP <status>` or a transport error. */
export type HubGet = (path: string) => Promise<unknown>;

const named = (value: unknown): value is { id: string; name: string } =>
  isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string';

function values<T>(replica: SyncReplica, kind: string, guard: (value: unknown) => value is T): T[] {
  const out: T[] = [];
  for (const record of replica.records.values())
    if (!record.deleted && record.kind === kind && guard(record.value)) out.push(record.value);
  return out;
}

/** Projects the `config` and `state` replicas into the shapes the REST endpoints return. */
export function homeDataFromReplicas(config: SyncReplica, state: SyncReplica): HubHomeData {
  const states: Record<string, Record<string, unknown>> = {};
  for (const [id, record] of state.records) {
    if (record.deleted || !isRecord(record.value) || !isRecord(record.value.state)) continue;
    states[id] = record.value.state;
  }
  return {
    devices: values(config, 'device', (value): value is HubDevicePayload => named(value)),
    rooms: values(config, 'room', named),
    scenes: values(config, 'scene', named),
    states,
  };
}

/** The pre-sync path: four full REST reads, used against Hubs without `/api/sync`. */
export async function fetchLegacyHomeData(get: HubGet): Promise<HubHomeData> {
  const list = <T>(value: unknown, key: string): T[] => {
    const items = isRecord(value) ? value[key] : undefined;
    return Array.isArray(items) ? (items as T[]) : [];
  };
  const [devices, states, rooms, scenes] = await Promise.all([
    get('/api/devices'),
    get('/api/states'),
    get('/api/rooms').catch(() => ({ rooms: [] })),
    get('/api/scenes').catch(() => ({ scenes: [] })),
  ]);
  const stateMap = isRecord(states) && isRecord(states.states) ? states.states : {};
  const typedStates: Record<string, Record<string, unknown>> = {};
  for (const [id, value] of Object.entries(stateMap)) if (isRecord(value)) typedStates[id] = value;
  return {
    devices: list<HubDevicePayload>(devices, 'devices'),
    rooms: list<HubRoomPayload>(rooms, 'rooms'),
    scenes: list<HubScenePayload>(scenes, 'scenes'),
    states: typedStates,
  };
}

export interface HubHomeFeedOptions {
  readonly get: HubGet;
  readonly open?: OpenLiveSocket;
  readonly endpoint: () => { readonly url: string; readonly token: string } | undefined;
  readonly onData: (data: HubHomeData, cached?: boolean) => void;
  /** Topics other than data (`preferences`, `home`, `capabilities`) and fallback polls. */
  readonly onHint?: (topic: string) => void;
  /** Durable replica store (persists cursors & records across app restarts for offline use). */
  readonly store?: SyncReplicaStore;
  /** Authenticated capability negotiator refreshed on startup, reconnect & `capabilities` notices. */
  readonly capabilities?: CapabilityNegotiator;
  /** Fallback poll interval while no live channel is healthy; 0 disables polling. */
  readonly compact?: boolean;
  readonly pollIntervalMs: number;
}

/**
 * Keeps the Mobile home current (Phase 78 §26.1). Against a Hub that serves the sync protocol it
 * pulls deltas when the live channel announces a change and polls only while that channel is
 * down; against an older Hub it keeps the four-request REST refresh.
 */
export class HubHomeFeed {
  private mode: 'unknown' | 'sync' | 'legacy' = 'unknown';
  private readonly engine: SyncEngine;
  private live?: HubLiveChannel;
  private poll?: ReturnType<typeof setInterval>;
  private foreground = false;
  private alive = true;

  private restored = false;
  private offline = false;

  constructor(private readonly options: HubHomeFeedOptions) {
    this.engine = new SyncEngine({
      get: options.get,
      store: options.store,
      kinds: options.compact
        ? undefined
        : { config: ['device', 'room', 'scene', 'preference', 'group', 'schedule'] },
    });
  }

  /** Restores cached offline replica & capability manifest immediately before network sync. */
  async hydrate(): Promise<void> {
    if (this.restored || !this.alive) return;
    this.restored = true;
    await Promise.all([
      this.engine.restore(['config', 'state', 'history']),
      this.options.capabilities?.restore(),
    ]);
    if (this.engine.replica('config').cursor || this.engine.replica('state').cursor) {
      this.publish(true);
    }
  }

  /**
   * Opportunistic background sync entry point for OS background tasks (iOS BGTaskScheduler /
   * Android WorkManager). Respects OS cancellation via `signal`; never assumes fixed intervals.
   */
  async runBackgroundSync(signal?: AbortSignal): Promise<boolean> {
    if (!this.alive || signal?.aborted) return false;
    await this.hydrate();
    const [config, state] = await Promise.all([
      this.engine.pull('config', signal),
      this.engine.pull('state', signal),
    ]);
    if (config || state) this.publish();
    return config || state;
  }

  get usesSync(): boolean {
    return this.mode === 'sync';
  }

  /** Pulls everything; keeps the last known data when the Hub is unreachable. */
  async refresh(): Promise<void> {
    if (!this.alive) return;
    await this.hydrate();
    void this.options.capabilities?.refresh().catch(() => undefined);
    if (this.mode !== 'legacy') {
      try {
        const [config, state] = await Promise.all([
          this.engine.pull('config'),
          this.engine.pull('state'),
        ]);
        const first = this.mode === 'unknown';
        this.mode = 'sync';
        if (first || this.offline || config || state) this.publish();
        if (this.foreground && this.options.open) this.liveChannel().start();
        return;
      } catch (error) {
        if (this.options.compact) {
          if (this.mode === 'sync' && !this.offline) this.publish(true);
          if (this.live?.isConnected) this.live.stop();
          throw error;
        }
        if (!(this.mode === 'unknown' && error instanceof Error && error.message === 'HTTP 404'))
          throw error;
        this.mode = 'legacy';
      }
    }
    this.options.onData(await fetchLegacyHomeData(this.options.get));
  }

  setForeground(active: boolean): void {
    this.foreground = active && this.alive;
    if (!this.foreground) {
      this.live?.stop();
      this.stopPolling();
      return;
    }
    void this.refresh().catch(() => undefined);
    if (this.mode === 'sync' && this.options.open) this.liveChannel().start();
    if (!this.live?.isConnected) this.startPolling();
  }

  dispose(): void {
    this.alive = false;
    this.setForeground(false);
  }

  private liveChannel(): HubLiveChannel {
    const open = this.options.open;
    if (!open) throw new Error('live_unavailable');
    this.live ??= new HubLiveChannel({
      open,
      compact: this.options.compact,
      endpoint: this.options.endpoint,
      onNotice: (notice) => this.notice(notice),
      onConnection: (connected) => {
        this.stopPolling();
        if (!connected) return this.startPolling();
        if (this.options.compact) this.startPolling(30_000);
        void this.refresh().catch(() => undefined);
      },
    });
    return this.live;
  }

  private notice(notice: LiveNotice): void {
    if (notice.topic === 'capabilities') {
      void this.options.capabilities?.refresh(true).catch(() => undefined);
      this.options.onHint?.('capabilities');
      return;
    }
    const pulls: Promise<boolean>[] = [];
    if (notice.topic === 'sync' || notice.registryChanged) pulls.push(this.engine.pull('config'));
    if (notice.topic === 'sync') {
      this.options.onHint?.('preferences');
      this.options.onHint?.('sync');
    }
    if (notice.topic === 'devices' || notice.topic === 'sync' || notice.registryChanged)
      pulls.push(this.engine.pull('state'));
    if (pulls.length === 0) return this.options.onHint?.(notice.topic);
    void Promise.all(pulls)
      .then((changed) => {
        if (changed.some(Boolean)) this.publish();
      })
      .catch(() => undefined);
  }

  private publish(cached = false): void {
    if (!this.alive) return;
    this.offline = cached;
    this.options.onData(
      homeDataFromReplicas(this.engine.replica('config'), this.engine.replica('state')),
      cached,
    );
  }

  private startPolling(interval = this.options.pollIntervalMs): void {
    if (this.poll || !this.foreground || this.options.pollIntervalMs <= 0) return;
    this.poll = setInterval(() => {
      void this.refresh().catch(() => undefined);
      this.options.onHint?.('poll');
    }, interval);
  }

  private stopPolling(): void {
    clearInterval(this.poll);
    this.poll = undefined;
  }
}
