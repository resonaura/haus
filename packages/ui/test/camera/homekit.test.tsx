/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BridgeSuggestionsPanel, CameraSettingsPanel } from '../../src/components/index.js';

describe('Apple Home Bridges & Camera HomeKit UI', () => {
  it('renders active Apple Home bridges, New bridge action, and Create bridge actions on suggestions', () => {
    const html = renderToStaticMarkup(
      <BridgeSuggestionsPanel
        status="loaded"
        bridges={[
          {
            id: 'haus-bridge-lighting',
            name: 'Lighting',
            username: '02:11:22:33:44:55',
            pin: '031-45-154',
            setupId: 'HAUS',
            setupUri: 'X-HM://00248SP1QHAUS',
            port: 51827,
            paired: false,
            controllerCount: 0,
            devices: [{ id: 'light.floor', name: 'Floor Lamp', serviceType: 'Lightbulb' }],
          },
        ]}
        eligibleDevices={[
          {
            id: 'light.floor',
            name: 'Floor Lamp',
            category: 'lighting',
            serviceType: 'Lightbulb',
            characteristicCount: 2,
            bridgedByBridgeId: 'haus-bridge-lighting',
          },
        ]}
        suggestions={[
          {
            name: 'Climate & Shades',
            devices: [
              { id: 'climate.main', name: 'Main Thermostat' },
              { id: 'cover.shades', name: 'Bedroom Shades' },
            ],
          },
        ]}
        onCreateBridge={() => undefined}
        onUpdateBridge={() => undefined}
        onResetBridge={() => undefined}
        onDeleteBridge={() => undefined}
      />,
    );

    expect(html).toContain('New bridge');
    expect(html).toContain('Active bridges');
    expect(html).toContain('Lighting');
    expect(html).toContain('Ready to pair');
    expect(html).toContain('Port 51827');
    expect(html).toContain('Accessories');
    expect(html).toContain('Create bridge');
    expect(html).toContain('Climate &amp; Shades · 2 accessories');
  });

  it('renders CameraSettingsPanel with active Apple Home QR pairing, setup code, and processor selector', () => {
    const html = renderToStaticMarkup(
      <CameraSettingsPanel
        settingsLoaded
        recordingEnabled
        activityAssistEnabled
        activityAssistMode="objects"
        activityAssistSupported
        homekitEnabled
        homekitStatusText="Pairing"
        homekitState="pairing"
        homekitProcessor="auto"
        homekitProcessorOptions={[
          { value: 'auto', label: 'NVR automatically · follow Live priorities' },
          { value: 'home', label: 'Haus Hub · uses local CPU' },
        ]}
        homekitPaired={false}
        pairingCode="031-45-154"
        pairingQr={{ size: 29, path: 'M4 4h1v1h-1z' }}
        pending={false}
        hiddenHome={false}
        hiddenApp={false}
        relatedControls={[]}
        metadata={[{ label: 'Entity', value: 'camera.porch', mono: true }]}
        onSetRecordingEnabled={() => undefined}
        onSetActivityAssist={() => undefined}
        onToggleHomeKit={() => undefined}
        onChangeHomeKitProcessor={() => undefined}
        onPairHomeKit={() => undefined}
        onStopHomeKitPairing={() => undefined}
        onResetHomeKit={() => undefined}
        onToggleHomeVisibility={() => undefined}
        onToggleAppVisibility={() => undefined}
        onRelatedAction={() => undefined}
      />,
    );

    expect(html).toContain('Apple Home');
    expect(html).toContain('Ready to pair');
    expect(html).toContain('031-45-154');
    expect(html).toContain('Stop pairing');
    expect(html).toContain('Video processing');
  });
});
