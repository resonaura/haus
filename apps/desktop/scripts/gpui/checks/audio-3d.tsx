/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { createTestRoot, hasNativeTestRenderer, type TestRenderer } from '@kgx/react/testing';
import type {
  IntercomEndpointDescriptor,
  PhysicalMediaDevice,
  SavedMediaGroup,
} from '@haus/core/media';
import { SurroundStageEditor, UniversalMediaWorkspace } from '@haus/ui/components';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { installKgxCanvasGlobals } from '@kgx/renderer-canvas';
import { colorToken, insets, pct, px, SolidMaterial, Theme } from '@kgx/ir';
import { Box, KgxUiProvider, Stack } from '@kgx/ui';
import { requireGpuiBun } from '../../../src/gpui/bun.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required');
installKgxCanvasGlobals();

const captureDir = process.env.HAUS_VISUAL_OUT_DIR;
if (captureDir) mkdirSync(captureDir, { recursive: true });
const outDir = captureDir ?? tmpdir();

const DEMO_SPEAKERS: readonly PhysicalMediaDevice[] = [
  {
    id: 'sp-front-l',
    scope: 'home-existing',
    name: 'Living Left Monitor',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'speaker',
    preferredProtocol: 'haus-native',
    entityIds: ['media_player.living_left'],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'sp-front-r',
    scope: 'home-existing',
    name: 'Living Right Monitor',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'speaker',
    preferredProtocol: 'haus-native',
    entityIds: ['media_player.living_right'],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'sp-tv-bar',
    scope: 'home-existing',
    name: 'Cinema Soundbar',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'tv',
    preferredProtocol: 'airplay2',
    entityIds: ['media_player.cinema_tv'],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: true,
  },
  {
    id: 'sp-sub',
    scope: 'home-existing',
    name: 'Living Subwoofer',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'speaker',
    preferredProtocol: 'physical',
    entityIds: [],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'sp-homepod-l',
    scope: 'home-existing',
    name: 'Rear Left HomePod mini',
    manufacturer: 'Apple',
    model: 'HomePod mini',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'speaker',
    preferredProtocol: 'airplay2',
    entityIds: ['media_player.rear_left_pod'],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: true,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'sp-homepod-r',
    scope: 'home-existing',
    name: 'Rear Right HomePod mini',
    manufacturer: 'Apple',
    model: 'HomePod mini',
    roomId: 'living',
    roomName: 'Living Room',
    category: 'speaker',
    preferredProtocol: 'airplay2',
    entityIds: ['media_player.rear_right_pod'],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: true,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'sp-nest-kitchen',
    scope: 'home-existing',
    name: 'Kitchen Google Nest Mini',
    manufacturer: 'Google',
    model: 'Google Nest Mini',
    roomId: 'kitchen',
    roomName: 'Kitchen',
    category: 'speaker',
    preferredProtocol: 'cast',
    entityIds: ['media_player.kitchen_nest'],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: true,
    supportsMicrophone: true,
    supportsSpeaker: true,
    supportsVideo: false,
  },
];

const DEMO_SPATIAL_GROUP: SavedMediaGroup = {
  id: 'grp-living-40',
  name: 'Living Room 4.0 Dual-DAC',
  mode: 'surround',
  layout: '4.0',
  members: [
    { physicalDeviceId: 'sp-front-l', assignedRoles: ['FL'], gainTrimDb: 0, delayOffsetMs: 14 },
    { physicalDeviceId: 'sp-front-r', assignedRoles: ['FR'], gainTrimDb: 0, delayOffsetMs: 14 },
    { physicalDeviceId: 'sp-homepod-l', assignedRoles: ['SL'], gainTrimDb: 0, delayOffsetMs: 0 },
    { physicalDeviceId: 'sp-homepod-r', assignedRoles: ['SR'], gainTrimDb: 0, delayOffsetMs: 0 },
  ],
  createdAt: 1000,
  updatedAt: 1000,
};

const DEMO_INTERCOM: readonly IntercomEndpointDescriptor[] = [
  {
    id: 'ic-living',
    kind: 'speaker',
    name: 'Living Room',
    roomName: 'Living Room',
    available: true,
    supportsMicrophone: true,
    supportsSpeaker: true,
    supportsEchoCancellation: true,
  },
  {
    id: 'ic-kitchen',
    kind: 'hub',
    name: 'Kitchen Hub',
    roomName: 'Kitchen',
    available: true,
    supportsMicrophone: true,
    supportsSpeaker: true,
    supportsEchoCancellation: true,
  },
];

async function settle(renderer: TestRenderer, turns = 14): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise((r) => setTimeout(r, 20));
    renderer.dispatchNativeEvents();
    renderer.flush();
  }
}

function assertCapture(renderer: TestRenderer, filename: string, minBytes: number): void {
  const path = join(outDir, filename);
  renderer.captureScreenshot(path);
  assert(existsSync(path), `Missing screenshot ${path}`);
  const size = statSync(path).size;
  assert(size > minBytes, `Expected ${filename} > ${minBytes} bytes, got ${size}`);
  if (!captureDir) rmSync(path, { force: true });
}

async function runScene(
  name: string,
  element: ReturnType<typeof createElement>,
  mode: 'dark' | 'light' = 'dark',
  theme: Theme = Theme.haus,
): Promise<void> {
  const { renderer, render, unmount } = createTestRoot({ width: 1080, height: 760 });
  try {
    render(
      createElement(KgxUiProvider, {
        contentHost: HAUS_CONTENT_HOST,
        mode,
        theme,
        children: createElement(Box, {
          style: {
            layout: { width: pct(100), height: pct(100), padding: insets(20) },
            material: new SolidMaterial(colorToken('background')),
          },
          children: element,
        }),
      }),
    );
    await settle(renderer, 16);
    assertCapture(renderer, name, 14_000);
  } finally {
    unmount();
  }
}

// 1. 7.1.4 Surround 3D Stage — Haus Pure-Neutral Dark theme
await runScene(
  'surround-714-dark.png',
  createElement(SurroundStageEditor, {
    activeRoles: ['FL', 'FC', 'FR', 'LFE', 'SL', 'SR', 'BL', 'BR', 'TFL', 'TFR', 'TRL', 'TRR'],
    speakerDevices: DEMO_SPEAKERS,
    selectedRole: 'FL',
    roleAssignments: {
      FL: 'sp-front-l',
      FR: 'sp-front-r',
      FC: 'sp-tv-bar',
      LFE: 'sp-sub',
      SL: 'sp-homepod-l',
      SR: 'sp-homepod-r',
      TFL: 'sp-front-l',
      TFR: 'sp-front-r',
    },
    onSelectRole: () => undefined,
    onAssignSpeaker: () => undefined,
    onTestChannelTone: () => undefined,
  }),
  'dark',
  Theme.haus,
);

// 2. 5.1 Surround 3D Stage — Haus Light theme
await runScene(
  'surround-51-light.png',
  createElement(SurroundStageEditor, {
    activeRoles: ['FL', 'FC', 'FR', 'LFE', 'SL', 'SR'],
    speakerDevices: DEMO_SPEAKERS,
    selectedRole: 'SL',
    roleAssignments: {
      FL: 'sp-front-l',
      FR: 'sp-front-r',
      FC: 'sp-tv-bar',
      LFE: 'sp-sub',
      SL: 'sp-homepod-l',
      SR: 'sp-homepod-r',
    },
    onSelectRole: () => undefined,
    onAssignSpeaker: () => undefined,
    onTestChannelTone: () => undefined,
  }),
  'light',
  Theme.haus,
);

// 3. Stereo Pair 3D Stage with HomePod mini mono pods — Warm Stone dark theme
await runScene(
  'stereo-pair-warm.png',
  createElement(SurroundStageEditor, {
    activeRoles: ['FL', 'FR'],
    speakerDevices: DEMO_SPEAKERS,
    selectedRole: 'FR',
    roleAssignments: { FL: 'sp-homepod-l', FR: 'sp-homepod-r' },
    onSelectRole: () => undefined,
    onAssignSpeaker: () => undefined,
    onTestChannelTone: () => undefined,
  }),
  'dark',
  Theme.preset('warm'),
);

const OFFLINE_UNSELECTED: readonly PhysicalMediaDevice[] = [
  {
    id: 'sp-offline-ipad',
    scope: 'home-existing',
    name: 'iPad (Offline)',
    roomName: 'Home',
    category: 'speaker',
    entityIds: [],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: false,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: false,
  },
  {
    id: 'sp-offline-appletv',
    scope: 'home-existing',
    name: 'AppleTV (Offline)',
    roomName: 'Home',
    category: 'tv',
    entityIds: [],
    endpoints: [],
    evidence: [],
    conflicts: [],
    available: false,
    supportsMicrophone: false,
    supportsSpeaker: true,
    supportsVideo: true,
  },
];

// 4. Optimized Speakers & TV tab: compact banners, 2-col grid, unselected offline hidden
await runScene(
  'workspace-clean-dark.png',
  createElement(
    Stack,
    { gapPx: 10, style: { layout: { width: pct(100) } } },
    createElement(UniversalMediaWorkspace, {
      initialTab: 'destinations',
      systemDriverStatus: {
        platform: 'darwin',
        state: 'installed',
        coreAudioPresent: true,
        isDefaultOutput: false,
      },
      onSelectSystemAudioAsDefault: () => undefined,
      nowPlayingSessions: [],
      devices: [...DEMO_SPEAKERS, ...OFFLINE_UNSELECTED],
      savedGroups: [DEMO_SPATIAL_GROUP],
      selectedDeviceIds: [],
      intercomEndpoints: DEMO_INTERCOM,
      onChangePlaybackMode: () => undefined,
      onStartCalibration: () => undefined,
      onToggleDevice: () => undefined,
      onSelectGroup: () => undefined,
      onPlayEverywhere: () => undefined,
      onSaveGroup: () => undefined,
      onSaveDeviceProfile: () => undefined,
      onTestChannelTone: () => undefined,
      onStartIntercom: () => undefined,
    }),
  ),
  'dark',
  Theme.haus,
);

// 5. Speakers & TV tab WITH saved 4.0 Dual-DAC Surround group selected (setup-aware 3D stage!)
await runScene(
  'workspace-spatial-group-dark.png',
  createElement(
    Stack,
    { gapPx: 10, style: { layout: { width: pct(100) } } },
    createElement(UniversalMediaWorkspace, {
      initialTab: 'destinations',
      nowPlayingSessions: [],
      devices: DEMO_SPEAKERS,
      savedGroups: [DEMO_SPATIAL_GROUP],
      selectedGroupId: DEMO_SPATIAL_GROUP.id,
      selectedDeviceIds: ['sp-front-l', 'sp-front-r', 'sp-homepod-l', 'sp-homepod-r'],
      intercomEndpoints: DEMO_INTERCOM,
      onToggleDevice: () => undefined,
      onSelectGroup: () => undefined,
      onSaveGroup: () => undefined,
      onSaveDeviceProfile: () => undefined,
      onTestChannelTone: () => undefined,
      onStartIntercom: () => undefined,
    }),
  ),
  'dark',
  Theme.haus,
);

// 6. Real GPUIX scroll isolation test: wheel inside Three.js MUST NOT scroll parent ScrollView,
//    while wheel below Three.js MUST scroll parent ScrollView!
{
  const { renderer, render, unmount } = createTestRoot({ width: 960, height: 640 });
  try {
    render(
      createElement(KgxUiProvider, {
        contentHost: HAUS_CONTENT_HOST,
        mode: 'dark',
        theme: Theme.haus,
        children: createElement(Box, {
          id: 'outer-page-scroll',
          style: {
            layout: {
              display: 'flex',
              direction: 'column',
              width: pct(100),
              height: px(640),
              overflowY: 'scroll',
            },
            material: new SolidMaterial(colorToken('background')),
          },
          children: createElement(
            Stack,
            { gapPx: 16, style: { layout: { width: pct(100), padding: insets(20) } } },
            createElement(SurroundStageEditor, {
              activeRoles: ['FL', 'FR'],
              speakerDevices: DEMO_SPEAKERS,
              selectedRole: 'FL',
              roleAssignments: { FL: 'sp-front-l', FR: 'sp-front-r' },
              onSelectRole: () => undefined,
              onAssignSpeaker: () => undefined,
            }),
            createElement(Box, {
              id: 'below-canvas-spacer',
              style: { layout: { width: pct(100), height: px(1200) } },
            }),
          ),
        }),
      }),
    );
    await settle(renderer, 14);

    const scrollEl = renderer.findByTestId('outer-page-scroll');
    const canvasEl = renderer.findByTestId('surround-stage-3d-canvas');
    assert(scrollEl, 'Missing outer-page-scroll in GPUIX');
    assert(canvasEl, 'Missing surround-stage-3d-canvas in GPUIX');
    const canvasBox = renderer.getElementBounds(canvasEl.id);
    assert(
      canvasBox && canvasBox.width > 100 && canvasBox.height > 100,
      'Invalid 3D canvas bounds',
    );

    // Wheel directly over 3D canvas -> parent scroll container MUST stay at scrollY === 0!
    renderer.nativeSimulateScrollWheel(
      canvasBox.x + canvasBox.width / 2,
      canvasBox.y + canvasBox.height / 2,
      0,
      -180,
    );
    await settle(renderer, 6);
    const afterCanvasWheel = renderer.getScrollOffset(scrollEl.id);
    assert(
      Math.abs(afterCanvasWheel?.[1] ?? 0) < 1,
      `Expected outer page NOT to scroll during Three.js wheel zoom, got scrollY=${String(afterCanvasWheel?.[1])}`,
    );

    // Wheel below 3D canvas -> parent scroll container MUST scroll!
    renderer.nativeSimulateScrollWheel(
      canvasBox.x + canvasBox.width / 2,
      canvasBox.y + canvasBox.height + 160,
      0,
      -180,
    );
    await settle(renderer, 6);
    const afterPageWheel = renderer.getScrollOffset(scrollEl.id);
    assert(
      (afterPageWheel?.[1] ?? 0) < -20,
      `Expected outer page to scroll normally outside Three.js, got scrollY=${String(afterPageWheel?.[1])}`,
    );
  } finally {
    unmount();
  }
}

console.log(
  'check-audio-3d: GPUIX Metal 3D themes, optimized Devices page, and Three.js scroll-isolation passed.',
);
process.exit(0);
