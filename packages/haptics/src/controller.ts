/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  parseHapticPreferences,
  type HapticPort,
  type HapticPreferences,
  type HapticState,
  type HapticEffect,
  type HapticInput,
  type VibrationEffect,
} from './contracts.js';
import { parseVibrationEffect } from './vibration.js';
import type { HapticBackend } from './backend.js';

/** One owner for queued pulses, native handles and device-local preferences in either host. */
export class HapticController implements HapticPort {
  private state: HapticState;
  private backend?: HapticBackend;
  private attempted = false;
  private probeAt = -Infinity;
  private disposed = false;
  private pendingSaves = 0;
  private busy = false;
  private setupIssue = false;
  private lastAt = -Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private writes = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  constructor(
    preferences: HapticPreferences,
    private readonly save: (next: HapticPreferences) => Promise<void>,
    private readonly active: () => boolean,
    private readonly load: (preferences: HapticPreferences) => HapticBackend,
    private readonly standard?: { perform(pattern: 'alignment'): boolean },
    private readonly now = () => performance.now(),
    controls?: HapticState['controls'],
  ) {
    this.state = {
      preferences: parseHapticPreferences(preferences),
      capability: 'unsupported',
      description: 'Feedback support has not been checked.',
      controls,
    };
  }
  getSnapshot = () => Object.freeze(this.state);
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.probe();
    return () => this.listeners.delete(listener);
  };
  private publish(capability: HapticState['capability'], description: string) {
    this.state = { ...this.state, capability, description };
    for (const listener of this.listeners) listener();
  }
  reportSetupFailure() {
    this.setupIssue = true;
    this.publish(
      'failed',
      'Feedback is off because saved settings could not be read. Save a setting to restore them.',
    );
  }
  probe() {
    if (
      this.disposed ||
      !this.state.preferences.enabled ||
      this.setupIssue ||
      this.backend?.capability === 'available'
    )
      return;
    const at = this.now();
    if (this.attempted && at - this.probeAt < 5000) return;
    this.attempted = true;
    this.probeAt = at;
    this.backend?.close();
    this.backend = undefined;
    try {
      this.backend = this.load(this.state.preferences);
      this.state = { ...this.state, controls: this.backend.controls };
      this.publish(this.backend.capability, this.backend.description);
    } catch {
      this.publish('failed', 'The haptic service could not be opened.');
    }
  }
  private windowActive(): boolean {
    try {
      return this.active();
    } catch {
      return false;
    }
  }
  perform(kind: HapticEffect, input?: HapticInput) {
    const preferences = this.state.preferences;
    if (
      this.disposed ||
      this.busy ||
      this.pendingSaves > 0 ||
      !this.windowActive() ||
      !preferences.enabled ||
      (kind === 'detent' ? !preferences.detents : !preferences.activation)
    )
      return;
    if (kind !== 'detent') {
      if (input !== 'pointer' && input !== 'touch') return;
      this.probe();
      try {
        if (!this.backend?.claimInput(input)) return;
      } catch {
        this.backend?.close();
        this.backend = undefined;
        this.publish('failed', 'The source trackpad could not be identified.');
        return;
      }
    }
    const at = this.now();
    if (at - this.lastAt < 35) return;
    this.lastAt = at;
    clearTimeout(this.timer);
    if (kind === 'detent' && this.standard?.perform('alignment')) return;
    const pulse = () => {
      this.timer = undefined;
      if (this.disposed || !this.windowActive() || !this.state.preferences.enabled) return;
      this.probe();
      if (!this.backend || this.backend.capability !== 'available') return;
      const backend = this.backend;
      try {
        const result = backend.pulse(this.state.preferences, kind);
        if (typeof result === 'boolean') {
          if (!result) this.failed(backend);
        } else {
          this.busy = true;
          void result
            .then(
              (ok) => {
                if (!ok) this.failed(backend);
              },
              () => this.failed(backend),
            )
            .finally(() => {
              this.busy = false;
            });
        }
      } catch {
        this.failed(backend);
      }
    };
    if (kind !== 'detent' && this.backend?.controls?.delay !== false)
      this.timer = setTimeout(pulse, preferences.delayMs);
    else pulse();
  }
  private failed(backend: HapticBackend) {
    if (this.disposed || this.backend !== backend) return;
    backend.close();
    this.backend = undefined;
    this.publish('failed', 'The haptic device or service stopped.');
  }
  async vibrate(effect: VibrationEffect): Promise<boolean> {
    const parsed = parseVibrationEffect(effect);
    if (
      this.disposed ||
      this.busy ||
      this.pendingSaves ||
      !this.state.preferences.enabled ||
      !this.windowActive()
    )
      return false;
    this.probe();
    const backend = this.backend;
    if (!backend?.vibrate) return false;
    const at = this.now();
    if (at - this.lastAt < 35) return false;
    this.lastAt = at;
    this.busy = true;
    try {
      return await backend.vibrate(parsed);
    } catch {
      this.failed(backend);
      return false;
    } finally {
      this.busy = false;
    }
  }
  update(next: HapticPreferences): Promise<void> {
    const parsed = parseHapticPreferences(next);
    this.cancel();
    this.pendingSaves++;
    this.writes = this.writes
      .catch(() => undefined)
      .then(async () => {
        await this.save(parsed);
        clearTimeout(this.timer);
        this.timer = undefined;
        const inputChanged = this.state.preferences.activation !== parsed.activation;
        this.state = { ...this.state, preferences: parsed };
        if (this.setupIssue)
          this.state = {
            ...this.state,
            capability: 'unsupported',
            description: 'Feedback settings restored. Device support has not been checked.',
          };
        this.setupIssue = false;
        if (!parsed.enabled || inputChanged) {
          this.backend?.close();
          this.backend = undefined;
          this.attempted = false;
        }
        if (parsed.enabled && this.listeners.size && this.windowActive()) this.probe();
        for (const listener of this.listeners) listener();
      })
      .finally(() => {
        this.pendingSaves--;
      });
    return this.writes;
  }
  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      this.backend?.cancel?.();
    } catch {
      if (this.backend) this.failed(this.backend);
    }
  }
  close() {
    this.disposed = true;
    this.cancel();
    this.backend?.close();
    this.backend = undefined;
    this.listeners.clear();
  }
}
