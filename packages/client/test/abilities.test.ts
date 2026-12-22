/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import {
  CapabilityNegotiator,
  buildCapabilityManifest,
  type CapabilityId,
  type CapabilityManifest,
  type CapabilityRuntimeReport,
} from '@haus/core/capabilities';
import { buildWorkspaceNavigation, compactNavigation, type HomeRoute } from '@haus/ui/components';
import { createAbilities, pageStanding } from '../src/home/abilities.js';

const NESTJS = [
  'hub.history',
  'hub.statistics',
  'home.rooms',
  'home.scenes',
  'automation.execute',
  'integration.native',
  'integration.kitsune.full',
  'integration.apps',
  'remote.ir.transmit',
  'media.playback.control',
  'media.audio.stream',
  'media.audio.route',
  'media.intercom',
  'camera.discovery',
  'camera.live',
  'camera.recording',
] as const;
/** A hub in firmware: no cameras, no audio of its own, no containers. */
const NANO = [
  'hub.history',
  'home.rooms',
  'home.scenes',
  'automation.execute',
  'integration.esphome',
  'remote.ir.transmit',
] as const;

function manifest(
  available: readonly CapabilityId[],
  others: Partial<Record<CapabilityId, CapabilityRuntimeReport['state']>> = {},
): CapabilityManifest {
  const base: readonly CapabilityId[] = [
    'hub.core',
    'hub.storage',
    'device.discovery',
    'device.commissioning',
  ];
  return buildCapabilityManifest({
    hub: {
      hubId: 'test',
      productModel: 'any',
      firmwareVersion: '1.0.0',
      apiVersion: 1,
      protocols: {},
    },
    hardware: { platform: 'os', radios: ['wifi'] },
    runtime: {
      ...Object.fromEntries([...base, ...available].map((id) => [id, { state: 'available' }])),
      ...Object.fromEntries(Object.entries(others).map(([id, state]) => [id, { state }])),
    },
  });
}

const home = { categories: [], navigationRooms: [], registeredDeviceCount: 0, hiddenCount: 0 };
const places = (of: CapabilityManifest | undefined): HomeRoute[] =>
  createAbilities(of)
    .navigation(buildWorkspaceNavigation(home, undefined, true))
    .flatMap((group) => group.items.map((item) => item.id));

describe('pages a hub can serve', () => {
  it('are all there on a full hub, on Home Assistant and on a hub from before manifests', () => {
    expect(places(manifest(NESTJS))).toEqual(places(undefined));
  });

  it('leave out what a hub in firmware will never have', () => {
    const nano = manifest(NANO);
    expect(places(undefined).filter((page) => !places(nano).includes(page))).toEqual([
      'audio',
      'addons',
    ]);
    expect(createAbilities(nano).shows('cameras')).toBe(false);
    expect(createAbilities(nano).shows('settings')).toBe(true);
    expect(createAbilities(nano).shows('room:hall')).toBe(true);
  });

  it('come back with another hub of the cluster', () => {
    const own = manifest(NANO);
    const joined = {
      ...own,
      capabilities: own.capabilities.map((entry) =>
        entry.id === 'camera.live'
          ? {
              ...entry,
              state: 'delegated' as const,
              provider: { kind: 'cluster' as const, id: 'pro' },
            }
          : entry,
      ),
    };
    expect(pageStanding(joined, 'cameras')).toBe('cluster');
    expect(createAbilities(joined).shows('cameras')).toBe(true);
  });

  it('stay, and say so, while the hub cannot serve them for a time', () => {
    const { shows, notice } = createAbilities(
      manifest(NANO, { 'automation.execute': 'unavailable' }),
    );
    expect(shows('automations')).toBe(true);
    expect(notice('automations')).toMatch(/right now/);
    expect(notice('scenes')).toBeUndefined();
  });

  it('are the ones of the bottom bar too', () => {
    const { navigation } = createAbilities(manifest(['home.rooms', 'automation.execute']));
    const bar = compactNavigation(navigation(buildWorkspaceNavigation(home)));
    expect(bar.map((item) => item.id)).toEqual(['home', 'rooms', 'automations', 'menu']);
  });
});

describe('what a hub says it can do', () => {
  it('is heard as soon as it is remembered, and again when it changes', async () => {
    const remembered = manifest(NANO);
    let answer = remembered;
    const negotiator = new CapabilityNegotiator(
      () => Promise.resolve({ status: 200, body: JSON.parse(JSON.stringify(answer)) }),
      { load: () => Promise.resolve({ manifest: remembered }), save: () => Promise.resolve() },
    );
    const heard: string[] = [];
    negotiator.subscribe(({ revision }) => heard.push(revision));
    await negotiator.restore();
    await negotiator.refresh();
    expect(heard).toEqual([remembered.revision]);
    answer = manifest(NESTJS);
    await negotiator.refresh();
    expect(heard).toEqual([remembered.revision, answer.revision]);
  });
});
