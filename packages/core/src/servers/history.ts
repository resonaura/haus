/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ResourceSample } from './types.js';

export type ServerHistoryNamespace = 'live' | 'demo';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STORAGE_KEY = 'haus:server-telemetry-history:v1';
const MAX_SERVERS_CACHED = 32;
const MAX_SAMPLES_STORED = 72;
const MAX_PERSIST_AGE_MS = 30 * 60_000;
const ROLLING_WINDOW_MS = 60_000;
const REANCHOR_TAIL_COUNT = 42;
const STORAGE_WRITE_THROTTLE_MS = 2_000;

interface PersistedEnvelope {
  readonly savedAt: number;
  readonly servers: Readonly<Record<string, readonly ResourceSample[]>>;
}

const memoryStore: Record<ServerHistoryNamespace, Map<string, readonly ResourceSample[]>> = {
  live: new Map(),
  demo: new Map(),
};

let hydratedLiveFromStorage = false;
let lastStorageWriteAt = 0;

function isValidNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function sanitizeSamples(raw: unknown): readonly ResourceSample[] {
  if (!Array.isArray(raw)) return [];
  const out: ResourceSample[] = [];
  let prevTime = Number.NEGATIVE_INFINITY;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.time !== 'number' || !Number.isFinite(rec.time)) continue;
    if (rec.time <= prevTime) continue;
    if (
      !isValidNumberOrNull(rec.cpu) ||
      !isValidNumberOrNull(rec.memory) ||
      !isValidNumberOrNull(rec.swap)
    ) {
      continue;
    }
    prevTime = rec.time;
    out.push({ time: rec.time, cpu: rec.cpu, memory: rec.memory, swap: rec.swap });
  }
  return out.slice(-MAX_SAMPLES_STORED);
}

function tryReadStorage(): StorageLike | null {
  const host = globalThis as { readonly window?: { readonly localStorage?: StorageLike } };
  if (!host.window) return null;
  try {
    const storage = host.window.localStorage;
    if (!storage || typeof storage.getItem !== 'function') return null;
    return storage;
  } catch {
    return null;
  }
}

function hydrateLiveFromStorage(now: number): void {
  if (hydratedLiveFromStorage) return;
  hydratedLiveFromStorage = true;
  const storage = tryReadStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedEnvelope>;
    if (
      typeof parsed.savedAt !== 'number' ||
      !Number.isFinite(parsed.savedAt) ||
      now - parsed.savedAt > MAX_PERSIST_AGE_MS ||
      !parsed.servers ||
      typeof parsed.servers !== 'object'
    ) {
      return;
    }
    let count = 0;
    for (const [serverId, list] of Object.entries(parsed.servers)) {
      if (count >= MAX_SERVERS_CACHED) break;
      const clean = sanitizeSamples(list);
      if (clean.length > 0 && !memoryStore.live.has(serverId)) {
        memoryStore.live.set(serverId, clean);
        count++;
      }
    }
  } catch {
    /* Ignore corrupt or unavailable browser storage. */
  }
}

function persistLiveToStorage(now: number, force = false): void {
  if (!force && now - lastStorageWriteAt < STORAGE_WRITE_THROTTLE_MS) return;
  const storage = tryReadStorage();
  if (!storage) return;
  lastStorageWriteAt = now;
  try {
    const servers: Record<string, readonly ResourceSample[]> = {};
    let count = 0;
    for (const [serverId, list] of memoryStore.live.entries()) {
      if (count >= MAX_SERVERS_CACHED) break;
      if (list.length === 0) continue;
      servers[serverId] = list.slice(-MAX_SAMPLES_STORED);
      count++;
    }
    const payload: PersistedEnvelope = { savedAt: now, servers };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* Storage quota or privacy mode — in-memory cache remains active. */
  }
}

/**
 * Restores cached server telemetry samples across page navigation (and reloads on Electron/Web).
 * Recent samples inside the rolling 60s window keep exact timestamps; older samples within 30m
 * are re-anchored behind `now` so returning to Servers immediately displays historical trends.
 */
export function readCachedServerHistory(
  namespace: ServerHistoryNamespace,
  now = Date.now(),
): Record<string, ResourceSample[]> {
  if (namespace === 'live') hydrateLiveFromStorage(now);
  const bucket = memoryStore[namespace];
  const result: Record<string, ResourceSample[]> = {};

  for (const [serverId, stored] of bucket.entries()) {
    if (stored.length === 0) continue;
    const last = stored[stored.length - 1]!;
    const ageMs = now - last.time;
    if (ageMs > MAX_PERSIST_AGE_MS || ageMs < -30_000) continue;

    if (ageMs < ROLLING_WINDOW_MS - 5_000) {
      const recent = stored.filter((sample) => sample.time >= now - ROLLING_WINDOW_MS - 5_000);
      if (recent.length > 0) {
        result[serverId] = recent.map((s) => ({ ...s }));
      }
    } else {
      const tail = stored.slice(-REANCHOR_TAIL_COUNT);
      const tailEnd = tail[tail.length - 1]!.time;
      const shift = now - 1_500 - tailEnd;
      result[serverId] = tail.map((sample) => ({
        time: Math.round(sample.time + shift),
        cpu: sample.cpu,
        memory: sample.memory,
        swap: sample.swap,
      }));
    }
  }
  return result;
}

/** Saves the latest server telemetry history map into the session cache (+ storage on web). */
export function writeCachedServerHistory(
  namespace: ServerHistoryNamespace,
  historyByServer: Readonly<Record<string, readonly ResourceSample[]>>,
  now = Date.now(),
): void {
  const bucket = memoryStore[namespace];
  for (const [serverId, samples] of Object.entries(historyByServer)) {
    if (samples.length === 0) continue;
    bucket.set(serverId, samples.slice(-MAX_SAMPLES_STORED));
  }
  while (bucket.size > MAX_SERVERS_CACHED) {
    const oldestKey = bucket.keys().next().value;
    if (oldestKey === undefined) break;
    bucket.delete(oldestKey);
  }
  if (namespace === 'live') {
    persistLiveToStorage(now);
  }
}

/** Clears cached server telemetry history (primarily for test isolation). */
export function clearCachedServerHistory(namespace?: ServerHistoryNamespace): void {
  if (namespace) {
    memoryStore[namespace].clear();
  } else {
    memoryStore.live.clear();
    memoryStore.demo.clear();
  }
  if (!namespace || namespace === 'live') {
    hydratedLiveFromStorage = false;
    lastStorageWriteAt = 0;
    try {
      tryReadStorage()?.removeItem(STORAGE_KEY);
    } catch {
      /* Ignore storage errors during cleanup. */
    }
  }
}
