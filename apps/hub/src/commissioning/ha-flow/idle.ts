/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HubIntegrationEntryService, PersistedIntegrationEntry } from '../entries.js';

/** Entry sources that never run inside the Python HA-flow worker. */
const NON_PYTHON_SOURCES = new Set(['app', 'homebridge', 'scrypted']);

/**
 * True when the entry is executed by the Python HA-flow worker (same rule as the runtime sync).
 * Disabled entries hold no subscriptions, so they do not keep the worker alive.
 */
export function isPythonBackedEntry(entry: PersistedIntegrationEntry): boolean {
  return !NON_PYTHON_SOURCES.has(entry.source) && entry.disabled_by === null;
}

export async function countPythonEntries(
  entries: Pick<HubIntegrationEntryService, 'ensureLoaded' | 'listEntries'>,
): Promise<number> {
  await entries.ensureLoaded();
  return (await entries.listEntries()).filter(isPythonBackedEntry).length;
}

/** Default idle period before a worker with no Python-backed entries is stopped (Phase 78 §10.2). */
export const HA_FLOW_IDLE_MS = 10 * 60_000;

export function resolveIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.HAUS_HA_FLOW_IDLE_MS;
  if (raw === undefined || raw === '') return HA_FLOW_IDLE_MS;
  const value = Number(raw);
  // 0 keeps the previous always-on behaviour; anything invalid falls back to the default.
  return Number.isSafeInteger(value) && value >= 0 ? value : HA_FLOW_IDLE_MS;
}

export interface HaFlowIdleProbe {
  /** The worker process exists right now. */
  readonly running: () => boolean;
  /** Persisted entries that must stay loaded in the worker (persistent subscriptions/polling). */
  readonly pythonEntries: () => Promise<number>;
  /** Calls in flight, maintenance, or config flows the user has not finished. */
  readonly busy: () => Promise<boolean>;
  readonly lastUsedAt: () => number;
  /** Disposes the worker; the next use starts a fresh one on demand. */
  readonly stop: () => Promise<void>;
}

/**
 * Stops the Python worker only when nothing depends on it: no Python-backed integration entry,
 * no call or maintenance in flight, no unfinished config flow, and no use for `idleMs`. Entries
 * with persistent subscriptions therefore never lose their runtime.
 */
export class HaFlowIdlePolicy {
  private timer?: NodeJS.Timeout;
  private checking = false;

  constructor(
    private readonly probe: HaFlowIdleProbe,
    readonly idleMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  start(intervalMs = Math.min(60_000, Math.max(1_000, this.idleMs))): void {
    if (this.idleMs === 0 || this.timer) return;
    this.timer = setInterval(() => void this.check().catch(() => undefined), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Returns true when the worker was stopped. */
  async check(): Promise<boolean> {
    if (this.idleMs === 0 || this.checking || !this.probe.running()) return false;
    if (this.now() - this.probe.lastUsedAt() < this.idleMs) return false;
    this.checking = true;
    try {
      if ((await this.probe.pythonEntries()) > 0) return false;
      if (await this.probe.busy()) return false;
      // Re-check after the awaits: a request may have arrived meanwhile.
      if (!this.probe.running() || this.now() - this.probe.lastUsedAt() < this.idleMs) return false;
      await this.probe.stop();
      return true;
    } finally {
      this.checking = false;
    }
  }
}
