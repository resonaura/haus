/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { OptimisticSessionController, sanitizeHomeLightMemories } from '@haus/core/optimistic';
import type { Preferences } from '@haus/core/preferences';
import { applyHaStateDeltaToSnapshot, type HaStateChangedDelta } from '../snapshot-delta.js';
import type { HausAction, Snapshot } from '../types.js';

export interface OptimisticHomeBridgeOptions {
  readonly send: (action: HausAction) => Promise<unknown>;
  readonly onProjectedSnapshot: (snapshot: Snapshot | null) => void;
  readonly onNotice: (message: string) => void;
}

/**
 * Owns authoritative server facts, reversible optimistic projection, and light output memory
 * for Haus client sessions across both Haus Hub and Home Assistant transports.
 */
export class OptimisticHomeBridge {
  readonly controller: OptimisticSessionController<Snapshot, HausAction>;
  private serverSnapshot: Snapshot | null = null;

  constructor(options: OptimisticHomeBridgeOptions) {
    this.controller = new OptimisticSessionController({
      getServerSnapshot: () => this.serverSnapshot,
      onInvalidate: () => {
        if (this.serverSnapshot) {
          options.onProjectedSnapshot(this.controller.project(this.serverSnapshot));
        }
      },
      onNotice: options.onNotice,
      send: options.send,
    });
  }

  get confirmed(): Snapshot | null {
    return this.serverSnapshot;
  }

  get pendingCount(): number {
    return this.controller.optimistic.size;
  }

  project(): Snapshot | null {
    return this.controller.project(this.serverSnapshot);
  }

  commitSnapshot(snapshot: Snapshot): Snapshot | null {
    const prev = this.serverSnapshot;
    const sceneIds = new Set(
      snapshot.states
        .filter((state) => state.entity_id.startsWith('scene.'))
        .map((state) => state.entity_id),
    );
    const preservedArtwork = prev?.sceneArtwork
      ? Object.fromEntries(Object.entries(prev.sceneArtwork).filter(([id]) => sceneIds.has(id)))
      : undefined;
    const preservedConfigs = prev?.sceneConfigs
      ? Object.fromEntries(Object.entries(prev.sceneConfigs).filter(([id]) => sceneIds.has(id)))
      : undefined;
    const merged: Snapshot = {
      ...snapshot,
      ...(preservedArtwork && Object.keys(preservedArtwork).length > 0
        ? { sceneArtwork: { ...preservedArtwork, ...snapshot.sceneArtwork } }
        : {}),
      ...(preservedConfigs && Object.keys(preservedConfigs).length > 0
        ? { sceneConfigs: { ...preservedConfigs, ...snapshot.sceneConfigs } }
        : {}),
    };
    this.serverSnapshot = this.controller.reconcileSnapshot(prev, merged);
    return this.project();
  }

  patchExtras(patch: Pick<Snapshot, 'sceneArtwork' | 'sceneConfigs'>): Snapshot | null {
    if (!this.serverSnapshot) return null;
    this.serverSnapshot = {
      ...this.serverSnapshot,
      ...(patch.sceneArtwork
        ? { sceneArtwork: { ...this.serverSnapshot.sceneArtwork, ...patch.sceneArtwork } }
        : {}),
      ...(patch.sceneConfigs
        ? { sceneConfigs: { ...this.serverSnapshot.sceneConfigs, ...patch.sceneConfigs } }
        : {}),
    };
    return this.project();
  }

  applyDelta(delta: HaStateChangedDelta): Snapshot | null | 'ignored' {
    if (!this.serverSnapshot) return null;
    if (delta.entity && !this.controller.reconcileEntity(delta.entity, delta.contextId)) {
      return 'ignored';
    }
    this.serverSnapshot = applyHaStateDeltaToSnapshot(this.serverSnapshot, delta);
    return this.project();
  }

  executeBatch(actions: readonly HausAction[]): Promise<void> {
    return this.controller.executeBatch(actions);
  }

  hydrateLightMemory(scope: string | undefined, preferences: Preferences): void {
    if (!scope) return;
    this.controller.optimistic.lightMemory.hydrate(scope, preferences.lightMemories?.[scope]);
  }

  mergeLightMemoryPreferences(
    scope: string | undefined,
    preferences: Preferences,
  ): Preferences | undefined {
    if (!scope) return undefined;
    const exported = this.controller.optimistic.lightMemory.export();
    if (!Object.keys(exported).length) return undefined;
    const lightMemories = sanitizeHomeLightMemories({
      ...preferences.lightMemories,
      [scope]: exported,
    });
    if (JSON.stringify(lightMemories) === JSON.stringify(preferences.lightMemories ?? {})) {
      return undefined;
    }
    return { ...preferences, lightMemories };
  }

  reset(clearServerSnapshot = false): Snapshot | null {
    this.controller.reset();
    if (clearServerSnapshot) this.serverSnapshot = null;
    return this.project();
  }

  dispose(): void {
    this.controller.dispose();
    this.serverSnapshot = null;
  }
}
