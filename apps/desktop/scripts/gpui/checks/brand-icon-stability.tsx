/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import {
  IntegrationsOverviewView,
  resetBrandIconCacheForTesting,
  type BrandIconPort,
  type PortableIntegrationCardItem,
} from '@haus/ui/components';
import { applyBrandIconDropShadow, GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { createGpuiBrandIconsBridge } from '../../../src/gpui/home/brand-service.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required');

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAADZc7J/AAAADklEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function verifyBridgeOmitsCompetingLocalRevision(): Promise<void> {
  const bridge = createGpuiBrandIconsBridge({
    sessionKind: () => 'haus-hub',
    isConnected: () => true,
    hubConnection: {
      brandIconTile: async (_kind, id) =>
        id === 'hue'
          ? { dataUri: SAMPLE_PNG, rendered: true, layout: 'inset', revision: 'hub-rev-9' }
          : null,
      brandIcon: async () => null,
    } as never,
    subscribeInvalidation: () => () => undefined,
  });

  const hue = await bridge.resolveTile?.(
    'integration',
    'hue',
    { appearance: 'default', variation: 'dark', tintHex: '#0a84ff', size: 46 },
    { name: 'Philips Hue' },
  );
  assert.equal(hue?.revision, 'hub-rev-9');

  const esphome = await bridge.resolveTile?.(
    'integration',
    'esphome',
    { appearance: 'default', variation: 'dark', tintHex: '#0a84ff', size: 46 },
    { name: 'ESPHome' },
  );
  assert.equal(
    esphome?.revision,
    undefined,
    'Local fallback tiles in Hub sessions must not emit competing local revisions',
  );
}

async function verifyIntegrationsIconsSettleWithoutLoop(): Promise<void> {
  resetBrandIconCacheForTesting();
  let resolveCount = 0;

  const port: BrandIconPort = {
    resolveTile: async (_kind, id) => {
      resolveCount += 1;
      // Intentionally return conflicting revisions across cards to verify no oscillation loop occurs.
      return {
        dataUri: SAMPLE_PNG,
        rendered: true,
        layout: 'inset',
        revision: id === 'hue' ? 'rev-hub-a' : 'rev-local-b',
      };
    },
    applyTileShadow: applyBrandIconDropShadow,
  };

  const cards: PortableIntegrationCardItem[] = [
    {
      domain: 'hue',
      displayName: 'Philips Hue',
      summary: '1 service',
      firstEntryTitle: 'Hue Bridge',
      secondEntryTitle: '',
      extraEntries: 0,
      entityCount: 5,
      hasAttention: false,
      attentionLabel: '',
      hasUpdate: false,
      allDisabled: false,
    },
    {
      domain: 'esphome',
      displayName: 'ESPHome',
      summary: '1 device',
      firstEntryTitle: 'foxyir',
      secondEntryTitle: '',
      extraEntries: 0,
      entityCount: 4,
      hasAttention: false,
      attentionLabel: '',
      hasUpdate: false,
      allDisabled: false,
    },
    {
      domain: 'homekit_controller',
      displayName: 'HomeKit Device',
      summary: '1 service',
      firstEntryTitle: 'Thermostat',
      secondEntryTitle: '',
      extraEntries: 0,
      entityCount: 2,
      hasAttention: false,
      attentionLabel: '',
      hasUpdate: false,
      allDisabled: false,
    },
  ];

  let bumpParent: (() => void) | undefined;
  function Harness() {
    const [tick, setTick] = useState(0);
    bumpParent = () => setTick((n) => n + 1);
    return createElement(
      HausUiProvider,
      { mode: 'dark', contentHost: GPUIX_CONTENT_HOST, brandIcons: port },
      createElement(IntegrationsOverviewView, {
        columns: 3,
        query: '',
        filter: 'all',
        filters: [{ id: 'all', label: 'All', count: cards.length }],
        cards,
        discoveredItems: [],
        discoveredCount: 0,
        issues: [],
        updates: null,
        repairCount: 0,
        updateCount: 0,
        onQueryChange: () => undefined,
        onFilterChange: () => undefined,
        onRefresh: () => undefined,
        onOpenRepairs: () => undefined,
        onOpenUpdates: () => undefined,
        onSelectDomain: () => undefined,
      }),
      createElement('div' as never, { testId: `tick-${tick}` }),
    );
  }

  const root = createTestRoot({ width: 1120, height: 760 });
  try {
    root.render(createElement(Harness));
    for (let i = 0; i < 6; i += 1) {
      await sleep(40);
      root.renderer.flush();
    }
    const settledCount = resolveCount;
    assert(
      settledCount > 0 && settledCount <= cards.length * 3,
      `Expected bounded initial icon resolves across mixed revisions, got ${settledCount}`,
    );

    // Wait an extra 250ms with periodic parent re-renders (simulating 1Hz live snapshots).
    for (let i = 0; i < 5; i += 1) {
      bumpParent?.();
      await sleep(50);
      root.renderer.flush();
    }
    assert.equal(
      resolveCount,
      settledCount,
      `Brand icons must remain cached instead of re-resolving continuously (before=${settledCount}, after=${resolveCount})`,
    );
  } finally {
    root.unmount();
    resetBrandIconCacheForTesting();
  }
}

await verifyBridgeOmitsCompetingLocalRevision();
await verifyIntegrationsIconsSettleWithoutLoop();
console.log('PASS GPUIX BrandIcon stability across mixed revisions and parent re-renders');
