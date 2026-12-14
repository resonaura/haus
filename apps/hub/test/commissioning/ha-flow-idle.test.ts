/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it, vi } from 'vitest';
import {
  HaFlowIdlePolicy,
  isPythonBackedEntry,
  resolveIdleMs,
  type HaFlowIdleProbe,
} from '../../src/commissioning/ha-flow/idle.js';
import type { PersistedIntegrationEntry } from '../../src/commissioning/entries.js';

function probe(overrides: Partial<HaFlowIdleProbe> = {}) {
  const stop = vi.fn(async () => undefined);
  return {
    stop,
    probe: {
      running: () => true,
      pythonEntries: async () => 0,
      busy: async () => false,
      lastUsedAt: () => 0,
      stop,
      ...overrides,
    } satisfies HaFlowIdleProbe,
  };
}

describe('Kitsune HA-flow worker idle policy (Phase 78 §10.2)', () => {
  it('stops an idle worker that no Python-backed entry needs', async () => {
    const { probe: p, stop } = probe();
    expect(await new HaFlowIdlePolicy(p, 1_000, () => 5_000).check()).toBe(true);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('never stops a worker serving entries, calls, flows or recent use', async () => {
    for (const overrides of [
      { pythonEntries: async () => 1 },
      { busy: async () => true },
      { lastUsedAt: () => 4_500 },
      { running: () => false },
    ] satisfies Partial<HaFlowIdleProbe>[]) {
      const { probe: p, stop } = probe(overrides);
      expect(await new HaFlowIdlePolicy(p, 1_000, () => 5_000).check()).toBe(false);
      expect(stop).not.toHaveBeenCalled();
    }
  });

  it('re-checks use after its awaits so a racing request keeps the worker', async () => {
    let last = 0;
    const { probe: p, stop } = probe({
      lastUsedAt: () => last,
      busy: async () => {
        last = 4_900;
        return false;
      },
    });
    expect(await new HaFlowIdlePolicy(p, 1_000, () => 5_000).check()).toBe(false);
    expect(stop).not.toHaveBeenCalled();
  });

  it('treats an idle period of 0 as always-on and validates the override', async () => {
    const { probe: p, stop } = probe();
    expect(await new HaFlowIdlePolicy(p, 0, () => 1e12).check()).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(resolveIdleMs({ HAUS_HA_FLOW_IDLE_MS: '0' })).toBe(0);
    expect(resolveIdleMs({ HAUS_HA_FLOW_IDLE_MS: '-5' })).toBe(600_000);
    expect(resolveIdleMs({})).toBe(600_000);
  });

  it('counts only enabled entries that run inside the Python worker', () => {
    const entry = (source: string, disabled: 'user' | null = null) =>
      ({ source, disabled_by: disabled }) as Pick<
        PersistedIntegrationEntry,
        'source' | 'disabled_by'
      > as PersistedIntegrationEntry;
    expect(isPythonBackedEntry(entry('user'))).toBe(true);
    expect(isPythonBackedEntry(entry('zeroconf'))).toBe(true);
    expect(isPythonBackedEntry(entry('user', 'user'))).toBe(false);
    for (const source of ['app', 'homebridge', 'scrypted'])
      expect(isPythonBackedEntry(entry(source))).toBe(false);
  });
});
