/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import type { HassEntity, Snapshot } from '@haus/ha/types';
import type { HausAccessory } from '@haus/ha/view/types';
import { MediaPlayerEntityFeature } from '@haus/core/device';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { DeviceDetailsModal } from '../../../src/gpui/home/device-modal.js';
import type { DeviceControl } from '../../../src/gpui/home/cards.js';
import type { HomeDevice } from '../../../src/gpui/home/model.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for appletv check');

const outDir = resolve(process.argv[2] ?? '/tmp/haus-appletv-check');
mkdirSync(outDir, { recursive: true });

const mediaEntity: HassEntity = {
  entity_id: 'media_player.bedroom_apple_tv',
  state: 'playing',
  last_changed: '2026-11-29T12:00:00Z',
  attributes: {
    friendly_name: 'Bedroom Apple TV',
    device_class: 'tv',
    app_name: 'YouTube',
    source: 'YouTube',
    source_list: [
      'YouTube',
      'Netflix',
      'Apple TV+',
      'Prime Video',
      'Criterion Channel',
      'Paramount+',
    ],
    media_title: 'Midnight City',
    media_artist: 'M83 · Hurry Up, We’re Dreaming',
    volume_level: 0.42,
    is_volume_muted: false,
    supported_features:
      MediaPlayerEntityFeature.PAUSE |
      MediaPlayerEntityFeature.PLAY |
      MediaPlayerEntityFeature.VOLUME_SET |
      MediaPlayerEntityFeature.VOLUME_MUTE |
      MediaPlayerEntityFeature.PREVIOUS_TRACK |
      MediaPlayerEntityFeature.NEXT_TRACK |
      MediaPlayerEntityFeature.SELECT_SOURCE |
      MediaPlayerEntityFeature.TURN_ON |
      MediaPlayerEntityFeature.TURN_OFF,
  },
};

const remoteEntity: HassEntity = {
  entity_id: 'remote.bedroom_apple_tv',
  state: 'on',
  last_changed: '2026-11-29T12:00:00Z',
  attributes: { friendly_name: 'Bedroom Apple TV Remote' },
};

const accessory: HausAccessory = {
  id: 'appletv-1',
  primaryEntityId: mediaEntity.entity_id,
  entityIds: [mediaEntity.entity_id, remoteEntity.entity_id],
  name: 'Bedroom Apple TV',
  areaId: 'bedroom',
  category: 'media',
  manufacturer: 'Apple',
  model: 'Apple TV 4K',
  availability: 'available',
  pending: false,
  state: mediaEntity,
  secondaryEntities: [remoteEntity],
  controls: [],
};

const snapshot: Snapshot = {
  states: [mediaEntity, remoteEntity],
  areas: [{ area_id: 'bedroom', name: 'Bedroom' }],
  entities: [
    { entity_id: mediaEntity.entity_id, device_id: 'atv-dev' },
    { entity_id: remoteEntity.entity_id, device_id: 'atv-dev' },
  ],
  devices: [
    { id: 'atv-dev', name: 'Bedroom Apple TV', manufacturer: 'Apple', model: 'Apple TV 4K' },
  ],
  services: {
    media_player: {
      turn_on: {},
      turn_off: {},
      media_play_pause: {},
      media_previous_track: {},
      media_next_track: {},
      volume_set: {},
      volume_mute: {},
      select_source: {},
    },
    remote: { send_command: {} },
  },
  config: { location_name: 'Home', unit_system: { temperature: '°C' } },
  user: { id: 'u1', name: 'Andrii', is_admin: true },
};

const device: HomeDevice = {
  id: mediaEntity.entity_id,
  accessory,
  name: 'Bedroom Apple TV',
  category: 'media',
  categoryLabel: 'Speakers & TVs',
  state: 'Playing',
  available: true,
  active: true,
  pending: false,
  favorite: false,
  accent: '#3b82f6',
  iconName: 'tv',
  deviceIcon: {
    name: 'Bedroom Apple TV',
    primaryEntityId: mediaEntity.entity_id,
    category: 'media',
    manufacturer: 'Apple',
    model: 'Apple TV 4K',
    deviceClass: 'tv',
  },
  stateKey: 'playing',
};

function boundsOf(renderer: ReturnType<typeof createTestRoot>['renderer'], testId: string) {
  const node = renderer.findByTestId(testId);
  assert(node, `Missing testId="${testId}"`);
  const bounds = renderer.getElementBounds(node.id);
  assert(bounds && bounds.width > 0 && bounds.height > 0, `Missing bounds for "${testId}"`);
  return bounds;
}

function clickId(renderer: ReturnType<typeof createTestRoot>['renderer'], testId: string) {
  const bounds = boundsOf(renderer, testId);
  renderer.nativeSimulateClick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, 0);
  renderer.dispatchNativeEvents();
  renderer.flush();
}

const calls: Array<{ target: unknown; intent: string; value: unknown }> = [];
const onControl: DeviceControl = (target, intent, value) => {
  calls.push({ target, intent, value });
};

for (const mode of ['dark', 'light'] as const) {
  const root = createTestRoot({ width: 1120, height: 820 });
  try {
    root.render(
      <HausUiProvider
        mode={mode}
        viewportWidth={1120}
        viewportHeight={820}
        contentHost={GPUIX_CONTENT_HOST}
      >
        <DeviceDetailsModal
          device={device}
          snapshot={snapshot}
          demo
          disabled={false}
          canFavorite
          onClose={() => undefined}
          onControl={onControl}
          onFavorite={() => undefined}
        />
      </HausUiProvider>,
    );
    root.renderer.flush();
    root.renderer.captureScreenshot(resolve(outDir, `appletv-desktop-${mode}.png`));

    if (mode === 'dark') {
      const prefix = `control-${mediaEntity.entity_id}`;
      const scrollBounds = boundsOf(root.renderer, `${prefix}-scroll`);
      const remoteCardBounds = boundsOf(root.renderer, `${prefix}-remote-card`);
      assert(
        remoteCardBounds.height >= scrollBounds.height,
        `Expected remote card height (${remoteCardBounds.height}) >= left section (${scrollBounds.height})`,
      );
      clickId(root.renderer, 'remote-apple-tv-pad-center');
      clickId(root.renderer, `${prefix}-remote-menu`);
      clickId(root.renderer, `${prefix}-remote-home`);
      clickId(root.renderer, `${prefix}-remote-mute`);
      clickId(root.renderer, `${prefix}-source-preset-Netflix`);
    }
  } finally {
    root.unmount();
  }
}

{
  const scrollMediaEntity: HassEntity = {
    ...mediaEntity,
    attributes: {
      ...mediaEntity.attributes,
      media_title: 'Midnight City · Special Extended Director Cut Edition',
      source_list: [
        'YouTube',
        'Netflix Ultra High Definition',
        'Apple TV+ Original Series',
        'Amazon Prime Video Channels',
        'The Criterion Collection',
        'Paramount+ With Showtime',
      ],
    },
  };
  const scrollAccessory: HausAccessory = {
    ...accessory,
    state: scrollMediaEntity,
  };
  const scrollDevice = { ...device, accessory: scrollAccessory };
  const scrollSnapshot: Snapshot = {
    ...snapshot,
    states: [scrollMediaEntity, remoteEntity],
  };

  const scrollRoot = createTestRoot({ width: 820, height: 760 });
  try {
    scrollRoot.render(
      <HausUiProvider
        mode="dark"
        viewportWidth={820}
        viewportHeight={760}
        contentHost={GPUIX_CONTENT_HOST}
      >
        <DeviceDetailsModal
          device={scrollDevice}
          snapshot={scrollSnapshot}
          demo
          disabled={false}
          canFavorite
          onClose={() => undefined}
          onControl={onControl}
          onFavorite={() => undefined}
        />
      </HausUiProvider>,
    );
    scrollRoot.renderer.flush();
    const prefix = `control-${mediaEntity.entity_id}`;
    const remoteBefore = boundsOf(scrollRoot.renderer, `${prefix}-remote-menu`);
    const leftScroll = scrollRoot.renderer.findByTestId(`${prefix}-scroll`);
    assert(leftScroll, `Missing ${prefix}-scroll`);
    const leftCardBounds = boundsOf(scrollRoot.renderer, `${prefix}-source-preset-YouTube`);
    scrollRoot.renderer.nativeSimulateScrollWheel(
      leftCardBounds.x + leftCardBounds.width / 2,
      leftCardBounds.y + leftCardBounds.height / 2,
      0,
      -120,
    );
    scrollRoot.renderer.dispatchNativeEvents();
    const offsetAfter = scrollRoot.renderer.getScrollOffset(leftScroll.id);
    assert(
      offsetAfter && offsetAfter[1] < 0,
      `Expected left column scroll offset < 0, got ${JSON.stringify(offsetAfter)}`,
    );
    scrollRoot.renderer.flush();
    const leftScrollBounds = boundsOf(scrollRoot.renderer, `${prefix}-scroll`);
    const remoteCard = boundsOf(scrollRoot.renderer, `${prefix}-remote-card`);
    assert(
      remoteCard.height >= leftScrollBounds.height,
      `Expected scrolled remote height (${remoteCard.height}) >= left section (${leftScrollBounds.height})`,
    );
    const remoteAfter = boundsOf(scrollRoot.renderer, `${prefix}-remote-menu`);
    assert.equal(
      remoteAfter.y,
      remoteBefore.y,
      'Remote must remain pinned when scrolling left column',
    );
  } finally {
    scrollRoot.unmount();
  }
}

assert.deepEqual(
  calls,
  [
    { target: remoteEntity.entity_id, intent: 'remote-command', value: 'select' },
    { target: remoteEntity.entity_id, intent: 'remote-command', value: 'menu' },
    { target: remoteEntity.entity_id, intent: 'remote-command', value: 'home' },
    { target: mediaEntity.entity_id, intent: 'media-mute', value: true },
    { target: mediaEntity.entity_id, intent: 'media-source', value: 'Netflix' },
  ],
  `Unexpected Apple TV control calls: ${JSON.stringify(calls)}`,
);

console.log(`PASS Apple TV GPUI modal & Remotes controls verified. Screenshots in ${outDir}`);
process.exit(0);
