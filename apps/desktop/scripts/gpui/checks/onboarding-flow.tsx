/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { createTestRoot, hasNativeTestRenderer } from '@gpuix/react/testing';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import {
  HomeOnboardingFlow,
  type DiscoveredHomeServer,
  type HomeOnboardingConnectRequest,
} from '@haus/ui/components';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { DESKTOP_TRAFFIC_LIGHT_POSITION, DESKTOP_WINDOW_CONTROLS_CLEARANCE } from '@haus/ui/tokens';
import { requireGpuiBun } from '../../../src/gpui/bun.js';
import { GpuiHomeRuntime } from '../../../src/gpui/home/runtime.js';
import { LiveHome } from '../../../src/gpui/home/view.js';
import { HomeWorkspace } from '../../../src/gpui/home/workspace.js';

requireGpuiBun();
assert(hasNativeTestRenderer, 'GPUIX native test renderer is required for onboarding-flow check');

const KEEP_SHOTS = process.env.HAUS_KEEP_SHOTS === '1';
const SHOT_DIR = resolve('/tmp/haus-onboarding-check');
mkdirSync(SHOT_DIR, { recursive: true });

const TRAFFIC_LIGHT_RIGHT_EDGE = DESKTOP_TRAFFIC_LIGHT_POSITION.x + 74;
const TRAFFIC_LIGHT_BOTTOM_EDGE = DESKTOP_TRAFFIC_LIGHT_POSITION.y + 20;

const SAMPLE_SERVERS: readonly DiscoveredHomeServer[] = [
  {
    id: 'mesh-1',
    name: 'Willow Home',
    url: 'https://192.168.4.44:8790',
    kind: 'haus-hub',
    targetType: 'home-network',
    hubCount: 2,
    memberNames: ['Living Room Hub', 'Garage Node'],
    onboarded: true,
  },
  {
    id: 'home-2',
    name: 'Studio Loft',
    url: 'https://192.168.4.88:8790',
    kind: 'haus-hub',
    targetType: 'home',
    onboarded: true,
  },
  {
    id: 'hub-3',
    name: 'Haus Hub Mini',
    url: 'http://192.168.4.95:8790',
    kind: 'haus-hub',
    targetType: 'standalone-hub',
    onboarded: false,
  },
];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function settle(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  frames = 3,
  ms = 45,
): Promise<void> {
  for (let i = 0; i < frames; i += 1) {
    renderer.flush();
    renderer.dispatchNativeEvents();
    // Advance past the longest entrance/stagger motion duration (~500ms) before
    // yielding to JS timers so TestGpuixRenderer never re-enters flush_effects
    // mid-flight when imperative spring MotionValues tick.
    renderer.clockFastForward(800);
    renderer.flush();
    await sleep(ms);
  }
  renderer.clockFastForward(800);
  renderer.flush();
}

function assertBounds(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  testId: string,
): { x: number; y: number; width: number; height: number } {
  const el = renderer.findByTestId(testId);
  assert(el, `Missing testId="${testId}"`);
  const bounds = renderer.getElementBounds(el.id);
  assert(bounds && bounds.width > 0 && bounds.height > 0, `Empty bounds for "${testId}"`);
  return bounds;
}

function assertClearOfLeftTrafficLights(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  testId: string,
): void {
  const bounds = assertBounds(renderer, testId);
  const overlapsX = bounds.x < TRAFFIC_LIGHT_RIGHT_EDGE;
  const overlapsY = bounds.y < TRAFFIC_LIGHT_BOTTOM_EDGE;
  assert(
    !(overlapsX && overlapsY),
    `Element "${testId}" (${JSON.stringify(bounds)}) overlaps left traffic lights (x < ${TRAFFIC_LIGHT_RIGHT_EDGE}, y < ${TRAFFIC_LIGHT_BOTTOM_EDGE})`,
  );
}

function assertCenteredCard(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  viewportWidth: number,
  label: string,
  minSideMargin = 14,
): void {
  const card = assertBounds(renderer, 'onboarding-card');
  const topbar = assertBounds(renderer, 'onboarding-topbar');
  assert(topbar.height >= 52, `${label}: topbar height ${topbar.height} must be >= 52px`);
  assert(
    card.y >= topbar.height,
    `${label}: card.y (${card.y}) must sit below topbar (${topbar.height})`,
  );
  assert(
    card.x >= minSideMargin,
    `${label}: card.x (${card.x}) must not hug the left screen edge (< ${minSideMargin})`,
  );
  const rightMargin = viewportWidth - (card.x + card.width);
  assert(
    rightMargin >= minSideMargin,
    `${label}: right margin (${rightMargin}) must not hug the right edge (< ${minSideMargin})`,
  );
  assert(
    Math.abs(card.x - rightMargin) <= 2,
    `${label}: card must be horizontally centered (left=${card.x}, right=${rightMargin})`,
  );
}

async function clickTestId(
  renderer: ReturnType<typeof createTestRoot>['renderer'],
  testId: string,
): Promise<void> {
  const b = assertBounds(renderer, testId);
  renderer.nativeSimulateClick(b.x + b.width / 2, b.y + b.height / 2, 0);
  renderer.dispatchNativeEvents();
  await settle(renderer, 3, 45);
}

function renderFlow(
  root: ReturnType<typeof createTestRoot>,
  mode: 'dark' | 'light',
  size: { width: number; height: number },
  props: Parameters<typeof HomeOnboardingFlow>[0],
) {
  root.render(
    createElement(HausUiProvider, {
      contentHost: GPUIX_CONTENT_HOST,
      mode,
      viewportWidth: size.width,
      viewportHeight: size.height,
      children: createElement(HomeOnboardingFlow, props),
    }),
  );
}

async function verifyTheme(mode: 'dark' | 'light'): Promise<void> {
  const size = { width: 1280, height: 860 };
  const root = createTestRoot(size);
  try {
    const { renderer } = root;
    const submitted: HomeOnboardingConnectRequest[] = [];
    let scannedCount = 0;

    // 1. Connect flow with left controls (macOS / YuzuOS Linux)
    renderFlow(root, mode, size, {
      mode: 'connect',
      servers: SAMPLE_SERVERS,
      scanning: false,
      busy: false,
      autoScan: false,
      windowControls: 'left',
      fullscreen: false,
      onConnect: (req) => {
        submitted.push(req);
      },
      onScan: () => {
        scannedCount += 1;
      },
      onExploreDemo: () => undefined,
    });
    await settle(renderer);
    assertCenteredCard(renderer, size.width, `connect-discovered-${mode}`);
    assertClearOfLeftTrafficLights(renderer, 'onboarding-brand-pill');
    assertClearOfLeftTrafficLights(renderer, 'hub-close');
    assertBounds(renderer, 'discovered-mesh-1');
    assertBounds(renderer, 'discovered-home-2');
    assertBounds(renderer, 'discovered-hub-3');
    assertBounds(renderer, 'hub-mode-haus');
    assertBounds(renderer, 'hub-explicit-ha');
    assertBounds(renderer, 'hub-url');
    assertBounds(renderer, 'hub-connect');
    assert(
      !renderer.findByTestId('discovery-header-spinner'),
      'Idle discovery should render no header spinner',
    );
    assert(
      !renderer.findByTestId('discovery-empty-spinner'),
      'Idle discovery with servers should render no empty spinner',
    );
    renderer.captureScreenshot(resolve(SHOT_DIR, `01-connect-discovered-${mode}.png`));

    await clickTestId(renderer, 'hub-discover');
    assert.equal(scannedCount, 1, 'Rescan button should invoke onScan');

    await clickTestId(renderer, 'hub-explicit-ha');
    assert(
      renderer.getAllText().some((t) => t.includes('Connect Home Assistant')),
      'Switching to Home Assistant segment should update headline',
    );
    renderer.captureScreenshot(resolve(SHOT_DIR, `02-connect-ha-${mode}.png`));

    await clickTestId(renderer, 'hub-mode-haus');
    await clickTestId(renderer, 'discovered-mesh-1');
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0]?.address, 'https://192.168.4.44:8790');
    assert.equal(submitted[0]?.selected?.name, 'Willow Home');

    // 2. Scanning state — MUST have exactly ONE spinner (never duplicate spinners!)
    renderFlow(root, mode, size, {
      mode: 'connect',
      servers: [],
      scanning: true,
      busy: false,
      autoScan: false,
      windowControls: 'left',
      fullscreen: false,
      onScan: () => undefined,
      onExploreDemo: () => undefined,
    });
    await settle(renderer);
    assertCenteredCard(renderer, size.width, `connect-scanning-${mode}`);
    assert(
      !renderer.findByTestId('discovery-header-spinner'),
      `Scanning empty state (${mode}) must NOT render a second spinner in the header`,
    );
    assertBounds(renderer, 'discovery-empty-spinner');
    assert(
      !renderer.findByTestId('hub-discover'),
      'Redundant disabled Rescan button should be hidden while empty scanning card is active',
    );
    renderer.captureScreenshot(resolve(SHOT_DIR, `03-connect-scanning-${mode}.png`));

    // 3. Pairing code step (Step 2 of 2) with error alert
    renderFlow(root, mode, size, {
      mode: 'connect',
      servers: SAMPLE_SERVERS,
      scanning: false,
      busy: false,
      pairingUrl: 'https://192.168.4.44:8790',
      error: 'That pairing code is not correct. Double-check the code shown on your other device.',
      autoScan: false,
      windowControls: 'left',
      fullscreen: false,
      onConnect: (req) => {
        submitted.push(req);
      },
      onCancelPairing: () => undefined,
      onExploreDemo: () => undefined,
    });
    await settle(renderer);
    assertCenteredCard(renderer, size.width, `pairing-step-${mode}`);
    assertBounds(renderer, 'pairing-target-summary');
    assertBounds(renderer, 'hub-code');
    assertBounds(renderer, 'hub-cancel-pairing');
    assertBounds(renderer, 'hub-connect');
    renderer.captureScreenshot(resolve(SHOT_DIR, `04-pairing-step-${mode}.png`));

    // 4. Manage connection mode
    renderFlow(root, mode, size, {
      mode: 'manage',
      servers: SAMPLE_SERVERS.slice(0, 2),
      scanning: false,
      busy: false,
      session: { name: 'Willow Home', url: 'https://192.168.4.44:8790', kind: 'haus-hub' },
      autoScan: false,
      windowControls: 'left',
      fullscreen: false,
      onBack: () => undefined,
      backLabel: 'Back to home',
    });
    await settle(renderer);
    assertCenteredCard(renderer, size.width, `manage-${mode}`);
    assertClearOfLeftTrafficLights(renderer, 'hub-close');
    assertBounds(renderer, 'onboarding-current-session');
    renderer.captureScreenshot(resolve(SHOT_DIR, `05-manage-connection-${mode}.png`));

    // 5. Session status / offline recovery screen
    renderFlow(root, mode, size, {
      mode: 'session-status',
      session: { name: 'Willow Home', url: 'https://192.168.4.44:8790', kind: 'haus-hub' },
      busy: false,
      offline: true,
      error: 'Could not reach Willow Home on the local network.',
      windowControls: 'left',
      fullscreen: false,
      onReconnect: () => undefined,
      onManageConnection: () => undefined,
      onDisconnect: () => undefined,
      onExploreDemo: () => undefined,
    });
    await settle(renderer);
    assertCenteredCard(renderer, size.width, `session-status-${mode}`);
    assertBounds(renderer, 'hub-reconnect');
    assertBounds(renderer, 'hub-manage-connection');
    assertBounds(renderer, 'hub-sign-out');
    renderer.captureScreenshot(resolve(SHOT_DIR, `06-session-recovery-${mode}.png`));
  } finally {
    root.unmount();
  }
}

async function verifyAdaptiveOsChromeAndHomeEntrance(): Promise<void> {
  // Windows / Linux right-side caption controls
  const size = { width: 1280, height: 860 };
  const rightRoot = createTestRoot(size);
  try {
    renderFlow(rightRoot, 'dark', size, {
      mode: 'connect',
      servers: SAMPLE_SERVERS.slice(0, 2),
      scanning: false,
      busy: false,
      autoScan: false,
      windowControls: 'native-right',
      onExploreDemo: () => undefined,
    });
    await settle(rightRoot.renderer);
    assertCenteredCard(rightRoot.renderer, size.width, 'windows-right-controls');
    const leftPill = assertBounds(rightRoot.renderer, 'onboarding-brand-pill');
    const rightAction = assertBounds(rightRoot.renderer, 'hub-close');
    assert(
      leftPill.x <= 32,
      `Right-controls OS should not waste left traffic-light space (got x=${leftPill.x})`,
    );
    assert(
      size.width - (rightAction.x + rightAction.width) >=
        DESKTOP_WINDOW_CONTROLS_CLEARANCE.rightWidthPx - 2,
      `Right action must stay clear of right-side caption controls (right edge=${rightAction.x + rightAction.width})`,
    );
    rightRoot.renderer.captureScreenshot(resolve(SHOT_DIR, '07-windows-right-controls-dark.png'));
  } finally {
    rightRoot.unmount();
  }

  // Standard Linux WM / Hyprland / external titlebar (`windowControls: 'none'`)
  const neutralRoot = createTestRoot(size);
  try {
    renderFlow(neutralRoot, 'dark', size, {
      mode: 'connect',
      servers: [],
      scanning: false,
      busy: false,
      autoScan: false,
      windowControls: 'none',
      onExploreDemo: () => undefined,
    });
    await settle(neutralRoot.renderer);
    assertCenteredCard(neutralRoot.renderer, size.width, 'linux-none-controls');
    const leftPill = assertBounds(neutralRoot.renderer, 'onboarding-brand-pill');
    const rightAction = assertBounds(neutralRoot.renderer, 'hub-close');
    const rightGap = size.width - (rightAction.x + rightAction.width);
    assert(
      Math.abs(leftPill.x - rightGap) <= 2,
      `External-titlebar OS should have symmetric left (${leftPill.x}) and right (${rightGap}) chrome margins`,
    );
    neutralRoot.renderer.captureScreenshot(resolve(SHOT_DIR, '08-linux-none-controls-dark.png'));
  } finally {
    neutralRoot.unmount();
  }

  // Home workspace arrival animation (`animateEntrance: true`) + adaptive Linux/Windows sidebar
  const homeRoot = createTestRoot(size);
  try {
    const snapshot = createDemoSnapshot();
    homeRoot.render(
      createElement(HomeWorkspace, {
        snapshot,
        preferences: { ...defaults, theme: 'dark' },
        systemTheme: 'dark',
        demo: true,
        animateEntrance: true,
        platform: { windowControls: 'none' },
        onControl: () => undefined,
        onFavorite: () => undefined,
        onTheme: () => undefined,
        onGrouping: () => undefined,
      }),
    );
    await settle(homeRoot.renderer, 4, 50);
    assertBounds(homeRoot.renderer, 'sidebar');
    assertBounds(homeRoot.renderer, 'desktop-page-title');
    homeRoot.renderer.captureScreenshot(resolve(SHOT_DIR, '09-home-entrance-settled-dark.png'));
  } finally {
    homeRoot.unmount();
  }
}

async function verifyCompactLiveHome(): Promise<void> {
  const requests: string[] = [];
  let confirmation: unknown;
  const runtime = new GpuiHomeRuntime(
    {
      assertAvailable() {},
      async loadHubSession() {
        return null;
      },
      async saveHubSession() {
        throw new Error('Fixture store is read-only.');
      },
      async clearHubSession() {
        throw new Error('Fixture store is empty.');
      },
    },
    async (input, init) => {
      requests.push(String(input));
      switch (new URL(String(input)).pathname) {
        case '/api/auth/identity':
          return Response.json({ hub: { hubId: 'fixture-hub', homeId: 'fixture-home' } });
        case '/api/auth/challenge':
          return Response.json({ sessionId: 'fixture-pairing', firstOnboarding: false });
        case '/api/auth/confirm':
          confirmation = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
          return Response.json({ error: 'invalid_pairing_code' }, { status: 401 });
        default:
          return Response.json({}, { status: 404 });
      }
    },
  );
  const size = { width: 480, height: 680 };
  const live = createTestRoot(size);
  try {
    await runtime.start();
    live.render(
      createElement(LiveHome, {
        runtime,
        platform: { windowControls: 'none' },
        systemTheme: 'dark',
        onExploreDemo: () => undefined,
      }),
    );
    await settle(live.renderer);
    assertCenteredCard(live.renderer, size.width, 'narrow-livehome', 12);

    const address = live.renderer.findByTestId('hub-url');
    assert(address, 'Missing hub-url in LiveHome');
    live.renderer.nativeSimulateKeystrokes(address.id, '1 2 7 . 0 . 0 . 1 enter');
    live.renderer.dispatchNativeEvents();
    await settle(live.renderer, 3, 40);

    const code = live.renderer.findByTestId('hub-code');
    assert(code, 'LiveHome should transition into Step 2 pairing code input');
    live.renderer.nativeSimulateKeystrokes(code.id, 'A B C D 1 2 3 4 enter');
    live.renderer.dispatchNativeEvents();
    await settle(live.renderer, 3, 40);

    assert.deepEqual(requests, [
      'http://127.0.0.1/api/auth/identity',
      'http://127.0.0.1/api/auth/challenge',
      'http://127.0.0.1/api/auth/confirm',
    ]);
    assert(confirmation && typeof confirmation === 'object');
    assert.equal(Reflect.get(confirmation, 'challengeCode'), 'ABCD1234');
    assert.equal(runtime.getSnapshot().error, 'That pairing code is not correct. Start again.');
    live.renderer.captureScreenshot(resolve(SHOT_DIR, '10-narrow-480-livehome-dark.png'));
  } finally {
    live.unmount();
    runtime.dispose();
  }
}

await verifyTheme('dark');
await verifyTheme('light');
await verifyAdaptiveOsChromeAndHomeEntrance();
await verifyCompactLiveHome();
console.log(
  `GPUIX onboarding flow check passed (single spinner, entrance & home transitions, macOS/YuzuOS/Windows/Linux adaptive chrome, narrow 480px).${KEEP_SHOTS ? ` Screenshots saved to ${SHOT_DIR}` : ''}`,
);
if (!KEEP_SHOTS) {
  rmSync(SHOT_DIR, { recursive: true, force: true });
}
