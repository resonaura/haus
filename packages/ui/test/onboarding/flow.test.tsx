/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CompactDashboard,
  ConnectHomePanel,
  DesktopTopbar,
  HomeConnectionStatusScreen,
  HomeOnboardingFlow,
  SidebarLayout,
  type DiscoveredHomeServer,
} from '../../src/components/index.js';
import { ConnectHomePanel as LegacyConnectHomePanel } from '../../src/components/connections/connect-panel.js';
import { HausUiProvider } from '../../src/primitives/index.js';
import { resolveWindowChromeSafeArea } from '../../src/tokens/chrome.js';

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

function countSpinners(html: string): number {
  return (html.match(/data-haus-kind="spinner"/g) ?? []).length;
}

describe('@haus/ui onboarding and home connection flow', () => {
  it('keeps legacy ConnectHomePanel re-export identical to onboarding ConnectHomePanel', () => {
    expect(LegacyConnectHomePanel).toBe(ConnectHomePanel);
  });

  it('adapts window-control safe areas across macOS, YuzuOS Linux, Windows, standard Linux, fullscreen, and narrow screens', () => {
    expect(resolveWindowChromeSafeArea({ windowControls: 'native-left' })).toMatchObject({
      controls: 'left',
      leftInsetPx: 108,
      rightInsetPx: 28,
      topBarHeightPx: 56,
    });
    expect(resolveWindowChromeSafeArea({ windowControls: 'traffic-left' })).toMatchObject({
      controls: 'left',
      leftInsetPx: 108,
      rightInsetPx: 28,
    });
    expect(resolveWindowChromeSafeArea({ windowControls: 'native-right' })).toMatchObject({
      controls: 'right',
      leftInsetPx: 28,
      rightInsetPx: 148,
    });
    expect(resolveWindowChromeSafeArea({ windowControls: 'custom-right' })).toMatchObject({
      controls: 'right',
      leftInsetPx: 28,
      rightInsetPx: 148,
    });
    expect(resolveWindowChromeSafeArea({ windowControls: 'none' })).toMatchObject({
      controls: 'none',
      leftInsetPx: 28,
      rightInsetPx: 28,
    });
    expect(
      resolveWindowChromeSafeArea({ windowControls: 'native-left', fullscreen: true }),
    ).toMatchObject({
      controls: 'none',
      leftInsetPx: 28,
      rightInsetPx: 28,
    });
    expect(
      resolveWindowChromeSafeArea({
        windowControls: 'none',
        narrow: true,
        safeArea: { top: 12, bottom: 24 },
      }),
    ).toMatchObject({
      controls: 'none',
      leftInsetPx: 16,
      rightInsetPx: 16,
      topBarHeightPx: 64,
      bottomInsetPx: 24,
    });

    const rightControlsHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="connect"
          servers={SAMPLE_SERVERS}
          autoScan={false}
          windowControls="native-right"
          onExploreDemo={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(rightControlsHtml).toContain('data-window-controls="right"');
    expect(rightControlsHtml).toContain('padding-left:28px');
    expect(rightControlsHtml).toContain('padding-right:148px');

    const neutralLinuxHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow mode="connect" servers={[]} autoScan={false} windowControls="none" />
      </HausUiProvider>,
    );
    expect(neutralLinuxHtml).toContain('data-window-controls="none"');
    expect(neutralLinuxHtml).toContain('padding-left:28px');
    expect(neutralLinuxHtml).toContain('padding-right:28px');
    expect(neutralLinuxHtml).not.toContain('padding-left:108px');
  });

  it('never renders duplicate spinners during local network scanning', () => {
    const emptyScanningHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="connect"
          servers={[]}
          scanning
          autoScan={false}
          onScan={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(countSpinners(emptyScanningHtml)).toBe(1);
    expect(emptyScanningHtml).toContain('Scanning your local network…');
    expect(emptyScanningHtml).not.toContain('id="hub-discover"');

    const refreshWithServersHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="connect"
          servers={SAMPLE_SERVERS}
          scanning
          autoScan={false}
          onScan={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(countSpinners(refreshWithServersHtml)).toBe(1);
    expect(refreshWithServersHtml).toContain('REFRESHING NETWORK…');

    const idleHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeOnboardingFlow
          mode="connect"
          servers={SAMPLE_SERVERS}
          scanning={false}
          autoScan={false}
          onScan={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(countSpinners(idleHtml)).toBe(0);
    expect(idleHtml).toContain('id="hub-discover"');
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
          windowControls="left"
          onBack={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(html).toContain('Manage home connection');
    expect(html).toContain('id="onboarding-current-session"');
    expect(html).toContain('Back to home');
    expect(html).toContain('Current');
    expect(html).toContain('padding-left:108px');
  });

  it('renders opening, session-status recovery, and startup error screens cleanly', () => {
    const openingHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <HomeConnectionStatusScreen kind="opening" windowControls="left" />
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
          windowControls="none"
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
          windowControls="right"
          onBack={() => undefined}
          backLabel="Back to demo home"
        />
      </HausUiProvider>,
    );
    expect(errorHtml).toContain('Session store locked.');
    expect(errorHtml).toContain('Back to demo home');
  });

  it('adapts SidebarLayout, DesktopTopbar, CompactDashboard, and embedded ConnectHomePanel', () => {
    const leftSidebarHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <SidebarLayout
          items={[{ id: 'home', label: 'Home', icon: 'house' }]}
          selected="home"
          onSelect={() => undefined}
          windowControls="left"
          animateEntrance
        >
          <div>Home</div>
        </SidebarLayout>
      </HausUiProvider>,
    );
    expect(leftSidebarHtml).toContain('height:45px');

    const rightSidebarHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <SidebarLayout
          items={[{ id: 'home', label: 'Home', icon: 'house' }]}
          selected="home"
          onSelect={() => undefined}
          windowControls="right"
        >
          <div>Home</div>
        </SidebarLayout>
      </HausUiProvider>,
    );
    expect(rightSidebarHtml).toContain('height:12px');
    expect(rightSidebarHtml).not.toContain('height:45px');

    const rightTopbarHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <DesktopTopbar
          homeName="Willow"
          heading="Overview"
          windowControls="native-right"
          onSearch={() => undefined}
          onNotifications={() => undefined}
          onSettings={() => undefined}
        />
      </HausUiProvider>,
    );
    expect(rightTopbarHtml).toContain('padding-right:148px');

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

    const compactRightHtml = renderToStaticMarkup(
      <HausUiProvider mode="dark">
        <CompactDashboard title="Diagnostics" windowControls="custom-right">
          <div>Body</div>
        </CompactDashboard>
      </HausUiProvider>,
    );
    expect(compactRightHtml).toContain('padding-right:148px');
    expect(compactRightHtml).toContain('Diagnostics');
  });
});
