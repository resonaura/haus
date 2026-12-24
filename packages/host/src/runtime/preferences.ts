/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { Preferences } from '@haus/core/preferences';
import type { OptimisticHomeBridge } from '@haus/ha/ui/optimistic-bridge';
import { updateFavorite } from '@haus/ha/view/home/actions';
import { NOT_YOURS } from '../home/rights.js';
import type { HubConnection } from '../hub/connection.js';
import { createHostPreferenceSession } from './ha-bridge.js';
import type { HostHomeState } from './state.js';

const POLL_MS = 15_000;

export interface HostPreferencesPorts {
  readonly state: () => HostHomeState;
  readonly update: (patch: Partial<HostHomeState>) => void;
  readonly perform: (failure: string, operation: () => Promise<void>) => Promise<void>;
  readonly optimistic: OptimisticHomeBridge;
  readonly connection: HubConnection;
}

/** What the hub remembers about how a home looks, kept the same here and there. */
export class HostPreferences {
  private session?: ReturnType<typeof createHostPreferenceSession>;

  constructor(private readonly ports: HostPreferencesPorts) {}

  get running(): boolean {
    return Boolean(this.session);
  }

  sync = async (): Promise<void> => {
    await this.session?.sync();
  };

  start(): Promise<void> {
    const { optimistic, connection, state, update } = this.ports;
    this.session ??= createHostPreferenceSession({
      getPreferences: () => state().preferences,
      applyPreferences: (preferences) => {
        optimistic.hydrateLightMemory(state().session?.url, preferences);
        const snapshot = optimistic.confirmed ? optimistic.project() : undefined;
        update({ preferences, ...(snapshot !== undefined ? { snapshot } : {}) });
      },
      connection,
      onStatus: (preferenceStatus) => update({ preferenceStatus }),
      intervalMs: POLL_MS,
    });
    return this.session.sync();
  }

  stop(): void {
    this.session?.stop();
    this.session = undefined;
  }

  save(patch: Partial<Preferences>, failure: string): Promise<void> {
    return this.ports.perform(failure, async () => {
      if (!this.allowed()) return;
      this.ports.update({ preferences: { ...this.ports.state().preferences, ...patch } });
      await this.sync();
    });
  }

  setFavorite(id: string, favorite: boolean): Promise<void> {
    return this.ports.perform('Could not update favorites.', async () => {
      const { snapshot, preferences } = this.ports.state();
      if (!snapshot || !this.allowed()) return;
      const next = updateFavorite(snapshot, preferences, id, favorite);
      if (!next) return;
      this.ports.update({ preferences: next });
      await this.sync();
    });
  }

  private allowed(): boolean {
    const { offline, preferenceStatus, rights, sessionKind } = this.ports.state();
    if (!rights.personalize) {
      this.ports.update({ error: NOT_YOURS });
      return false;
    }
    return (
      !offline && (sessionKind !== 'haus-hub' || (preferenceStatus === 'synced' && this.running))
    );
  }
}
