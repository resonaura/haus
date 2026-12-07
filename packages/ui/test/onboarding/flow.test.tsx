/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CompactDashboard,
  ConnectHomePanel,
  HomeConnectionStatusScreen,
  HomeOnboardingFlow,
  type DiscoveredHomeServer,
} from '../../src/components/index.js';
import { ConnectHomePanel as LegacyConnectHomePanel } from '../../src/components/connections/connect-panel.js';
import { HausUiProvider } from '../../src/primitives/index.js';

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
    id: 'hub-2',
    name: 'Haus Hub Mini',
    url: 'http://192.168.4.95:8790',
    kind: 'haus-hub',
    targetType: 'standalone-hub',
    onboarded: false,
  },
];

describe('@haus/ui onboarding and home connection flow', () => {
  it('keeps legacy ConnectHomePanel re-export identical to onboarding ConnectHomePanel', () => {
    expect(LegacyConnectHomePanel).toBe(ConnectHomePanel);
  });

  it('reserves macOS traffic-light clearance in OnboardingShell and drops it in fullscreen', () => {
    const windowedHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="connect"
          servers={SAMPLE_SERVERS}
          autoScan={false}
          trafficLights
          fullscreen={false}
          onExploreDemo={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(windowedHtml).toContain('id="onboarding-shell"');
    expect(windowedHtml).toContain('id="onboarding-topbar"');
    expect(windowedHtml).toContain('padding-left:108px');
    expect(windowedHtml).toContain('min-height:56px');
    expect(windowedHtml).toContain('Welcome to Haus');
    expect(windowedHtml).toContain('Willow Home');
    expect(windowedHtml).toContain('Mesh · 2 Hubs');
    expect(windowedHtml).toContain('Haus Hub Mini');
    expect(windowedHtml).toContain('Set up');
    expect(windowedHtml).toContain('Explore demo home');

    const fullscreenHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow mode="connect" servers={[]} autoScan={false} trafficLights fullscreen />
      </HausUiProvider>,
    );
    expect(fullscreenHtml).not.toContain('padding-left:108px');
    expect(fullscreenHtml).toContain('No Homes found automatically');
  });

  it('renders Step 2 encrypted pairing code view with target Home context and error banner', () => {
    const html = renderToStaticMarkup(
      <HausUiProvider mode="light">
        <HomeOnboardingFlow
          mode="connect"
          servers={SAMPLE_SERVERS}
          pairingUrl="https://192.168.4.44:8790"
          error="That pairing code is not correct."
          autoScan={false}
          onCancelPairing={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(html).toContain('Step 2 of 2');
    expect(html).toContain('Confirm pairing code');
    expect(html).toContain('id="pairing-target-summary"');
    expect(html).toContain('Willow Home');
    expect(html).toContain('Encrypted');
    expect(html).toContain('id="hub-code"');
    expect(html).toContain('id="hub-cancel-pairing"');
    expect(html).toContain('Pair with this Home');
    expect(html).toContain('That pairing code is not correct.');
  });

  it('marks the active Home as Current in manage mode and shows active session banner', () => {
    const html = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="manage"
          servers={SAMPLE_SERVERS}
          session={{ name: 'Willow Home', url: 'https://192.168.4.44:8790', kind: 'haus-hub' }}
          autoScan={false}
          trafficLights
          onBack={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(html).toContain('Manage home connection');
    expect(html).toContain('id="onboarding-current-session"');
    expect(html).toContain('Back to home');
    expect(html).toContain('Current');
  });

  it('renders opening, session-status recovery, and startup error screens cleanly', () => {
    const openingHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeConnectionStatusScreen kind="opening" trafficLights />
      </HausUiProvider>,
    );
    expect(openingHtml).toContain('Opening your Home');
    expect(openingHtml).toContain('Opening the desktop session store…');

    const recoveryHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="session-status"
          session={{ name: 'Willow Home', url: 'https://192.168.4.44:8790', kind: 'haus-hub' }}
          offline
          error="Hub is unreachable."
          trafficLights
          onReconnect={() => undefined}
          onManageConnection={() => undefined}
          onDisconnect={() => undefined}
          onExploreDemo={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(recoveryHtml).toContain('Willow Home');
    expect(recoveryHtml).toContain('Hub is unreachable.');
    expect(recoveryHtml).toContain('id="hub-reconnect"');
    expect(recoveryHtml).toContain('id="hub-manage-connection"');
    expect(recoveryHtml).toContain('id="hub-sign-out"');
    expect(recoveryHtml).toContain('Explore demo home');

    const errorHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="error"
          error="Session store locked."
          trafficLights
          onBack={() => undefined}
          backLabel="Back to demo home"
        />
      </HausUiProvider>,
    );
    expect(errorHtml).toContain('Session store locked.');
    expect(errorHtml).toContain('Back to demo home');
  });

  it('keeps embedded ConnectHomePanel and CompactDashboard traffic-light clearance working', () => {
    const embeddedHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <ConnectHomePanel
          showHeader={false}
          servers={SAMPLE_SERVERS}
          scanning={false}
          pending={false}
          explicitHa
          url="http://homeassistant.local:8123"
          code=""
          pairingUrl={null}
          onUrlChange={() => undefined}
          onCodeChange={() => undefined}
          onSubmit={() => undefined}
          onToggleExplicitHa={() => undefined}
          onScan={() => undefined}
          onClose={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(embeddedHtml).not.toContain('Welcome to Haus');
    expect(embeddedHtml).toContain('Home Assistant address');
    expect(embeddedHtml).toContain('Connect Home Assistant');
    expect(embeddedHtml).not.toContain('Set up');

    const compactHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <CompactDashboard title="Diagnostics" trafficLights>
          <div>Body</div>
        </CompactDashboard>
      </HausUiProvider>,
    );
    expect(compactHtml).toContain('padding-left:108px');
    expect(compactHtml).toContain('Diagnostics');
  });
});
