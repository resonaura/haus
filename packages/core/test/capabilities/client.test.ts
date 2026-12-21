/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it, vi } from 'vitest';
import {
  buildCapabilityManifest,
  CapabilityNegotiator,
  type CapabilityManifest,
} from '../../src/capabilities/index.js';

function sampleManifest(cameraDelegatedTo?: string): CapabilityManifest {
  return buildCapabilityManifest({
    hub: {
      hubId: 'nano-1',
      productModel: 'nano',
      firmwareVersion: '1.0.0',
      apiVersion: 1,
      protocols: { capabilities: 1, live: 1, sync: 1 },
    },
    hardware: {
      platform: 'mcu',
      radios: ['wifi'],
      psramMiB: 0,
    },
    runtime: {
      'hub.core': { state: 'available' },
      'automation.execute': { state: 'available' },
    },
    ...(cameraDelegatedTo
      ? { delegated: { 'camera.live': { kind: 'cluster', id: cameraDelegatedTo } } }
      : {}),
  });
}

describe('CapabilityNegotiator (Stage I)', () => {
  it('negotiates ETag/304, persists cache across restarts, and distinguishes local vs cluster vs hidden', async () => {
    let manifest = sampleManifest();
    const saved: { manifest?: CapabilityManifest; etag?: string } = {};
    const fetcher = vi.fn(async (_path: string, headers: Readonly<Record<string, string>>) => {
      const etag = `"${manifest.revision}"`;
      if (headers['If-None-Match'] === etag) return { status: 304, etag };
      return { status: 200, etag, body: manifest };
    });
    const cache = {
      load: async () =>
        saved.manifest ? { manifest: saved.manifest, etag: saved.etag } : undefined,
      save: async (entry: { readonly manifest: CapabilityManifest; readonly etag?: string }) => {
        saved.manifest = entry.manifest;
        saved.etag = entry.etag;
      },
    };

    const client = new CapabilityNegotiator(fetcher, cache);
    await client.refresh();
    expect(client.view('hub.core').presentation).toBe('local');
    expect(client.view('camera.live').presentation).toBe('hidden');
    expect(client.canUse('camera.live')).toBe(false);

    // Second refresh hits 304 Not Modified via ETag!
    await client.refresh();
    expect(fetcher).toHaveBeenLastCalledWith('/api/capabilities', {
      'If-None-Match': `"${manifest.revision}"`,
    });

    // Cluster Air Hub joins -> revision changes -> camera.live becomes cluster-delegated!
    manifest = sampleManifest('air-1');
    const changed = vi.fn();
    client.subscribe(changed);
    await client.syncRevision(manifest.revision);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(client.view('camera.live')).toMatchObject({
      presentation: 'cluster',
      provider: { kind: 'cluster', id: 'air-1' },
    });
    expect(client.canUse('camera.live')).toBe(true);
    expect(client.isLocal('camera.live')).toBe(false);

    // Cold restart restores cached manifest & ETag immediately before network refresh!
    const restarted = new CapabilityNegotiator(fetcher, cache);
    await restarted.restore();
    expect(restarted.revision).toBe(manifest.revision);
    expect(restarted.view('camera.live').presentation).toBe('cluster');
  });
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

it('ignores stale restores and completions after a session reset', async () => {
  const old = sampleManifest('camera-hub');
  const fresh = sampleManifest();
  const load = deferred<{ manifest: CapabilityManifest }>();
  const fetch = deferred<{ status: number; body: CapabilityManifest }>();
  const client = new CapabilityNegotiator(() => fetch.promise, {
    load: () => load.promise,
    save: async () => {},
  });
  const pending = client.restore();
  const active = client.refresh(true);
  fetch.resolve({ status: 200, body: fresh });
  await active;
  load.resolve({ manifest: old });
  await pending;
  expect(client.revision).toBe(fresh.revision);
  const late = client.refresh();
  client.reset();
  await late;
  expect(client.manifest).toBeUndefined();
});
