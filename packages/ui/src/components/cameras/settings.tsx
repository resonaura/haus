/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Pressable, Row, Stack, Text } from '../../primitives/index.js';
import type { CameraControl } from '@haus/core/transport';
import { CameraRelatedControls, CameraMetadata, type CameraControlAction } from './parameters.js';
import {
  CameraRecordingSettings,
  CameraLightSettings,
  surfaceCardStyle,
  inkText,
} from './settings-controls.js';
import { CameraHomeKitCard, CameraHomeKitActions, type CameraHomeKitQrData } from './homekit.js';
import { UiIcon } from '../icon.js';

export function CameraSettingsPanel({
  settingsLoaded,
  recordingEnabled,
  activityAssistEnabled,
  activityAssistMode,
  activityAssistSupported,
  indicatorLight,
  nightVision,
  homekitEnabled,
  homekitStatusText,
  homekitState,
  homekitMessage,
  homekitPrebufferReady,
  homekitProcessorName,
  homekitProcessor,
  homekitProcessorOptions,
  homekitPaired,
  pairingCode,
  pairingQr,
  pending,
  error,
  hiddenHome,
  hiddenApp,
  relatedControls,
  metadata,
  onSetRecordingEnabled,
  onSetActivityAssist,
  onToggleIndicator,
  onToggleNightVision,
  onToggleHomeKit,
  onChangeHomeKitProcessor,
  onPairHomeKit,
  onStopHomeKitPairing,
  onResetHomeKit,
  onToggleHomeVisibility,
  onToggleAppVisibility,
  onRelatedAction,
}: {
  readonly settingsLoaded: boolean;
  readonly recordingEnabled: boolean;
  readonly activityAssistEnabled: boolean;
  readonly activityAssistMode: 'objects' | 'motion';
  readonly activityAssistSupported: boolean;
  readonly indicatorLight?: { readonly available: boolean; readonly value: boolean };
  readonly nightVision?: { readonly available: boolean; readonly value: boolean };
  readonly homekitEnabled: boolean;
  readonly homekitStatusText?: string;
  readonly homekitState?: string;
  readonly homekitMessage?: string;
  readonly homekitPrebufferReady?: boolean;
  readonly homekitProcessorName?: string;
  readonly homekitProcessor?: string;
  readonly homekitProcessorOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly homekitPaired?: boolean;
  readonly pairingCode?: string;
  readonly pairingQr?: CameraHomeKitQrData;
  readonly pending: boolean;
  readonly error?: string;
  readonly hiddenHome: boolean;
  readonly hiddenApp: boolean;
  readonly relatedControls: readonly CameraControl[];
  readonly metadata: readonly {
    readonly label: string;
    readonly value: string;
    readonly mono?: boolean;
  }[];
  readonly onSetRecordingEnabled: (enabled: boolean) => void;
  readonly onSetActivityAssist: (enabled: boolean, mode: 'objects' | 'motion') => void;
  readonly onToggleIndicator?: (value: boolean) => void;
  readonly onToggleNightVision?: (value: boolean) => void;
  readonly onToggleHomeKit?: (enabled: boolean) => void;
  readonly onChangeHomeKitProcessor?: (processor: string) => void;
  readonly onPairHomeKit?: () => void;
  readonly onStopHomeKitPairing?: () => void;
  readonly onResetHomeKit?: () => void;
  readonly onToggleHomeVisibility: () => void;
  readonly onToggleAppVisibility: () => void;
  readonly onRelatedAction: CameraControlAction;
}) {
  const drawerButton = (
    id: string,
    label: string,
    icon: 'eye' | 'eye-off' | undefined,
    onActivate: () => void,
  ) => (
    <Pressable
      id={id}
      onActivate={onActivate}
      style={{
        layout: {
          display: 'flex',
          direction: 'row',
          alignItems: 'center',
          gap: px(8),
          width: pct(100),
          padding: insets(8, 12),
        },
        corners: corners(11),
        material: new SolidMaterial(rgba(255, 255, 255, 0.08)),
        border: { width: 1, color: rgba(255, 255, 255, 0.12) },
        states: { hover: { material: new SolidMaterial(rgba(255, 255, 255, 0.14)) } },
      }}
    >
      <Row align="center" gapPx={8} style={{ pointerEvents: 'none' }}>
        {icon && <UiIcon name={icon} size={14} color="rgba(255, 255, 255, 0.85)" />}
        <Text size={11.5} weight={500} style={inkText}>
          {label}
        </Text>
      </Row>
    </Pressable>
  );

  return (
    <Stack gapPx={14} style={{ layout: { width: pct(100) } }}>
      <Text size={16} weight={600} style={inkText}>
        Camera settings
      </Text>

      {error && (
        <Text tone="critical" size={12}>
          {error}
        </Text>
      )}

      <CameraRecordingSettings
        settingsLoaded={settingsLoaded}
        recordingEnabled={recordingEnabled}
        activityAssistEnabled={activityAssistEnabled}
        activityAssistMode={activityAssistMode}
        activityAssistSupported={activityAssistSupported}
        pending={pending}
        onSetRecordingEnabled={onSetRecordingEnabled}
        onSetActivityAssist={onSetActivityAssist}
      />

      <CameraLightSettings
        indicatorLight={indicatorLight}
        nightVision={nightVision}
        pending={pending}
        onToggleIndicator={onToggleIndicator}
        onToggleNightVision={onToggleNightVision}
      />

      {onToggleHomeKit && (
        <CameraHomeKitCard
          enabled={homekitEnabled}
          loaded={settingsLoaded}
          pending={pending}
          status={homekitStatusText}
          onToggle={onToggleHomeKit}
        >
          {(homekitEnabled || homekitPaired) && (
            <CameraHomeKitActions
              paired={homekitPaired}
              state={homekitState}
              message={homekitMessage}
              prebufferReady={homekitPrebufferReady}
              processorName={homekitProcessorName}
              processor={homekitProcessor}
              processorOptions={homekitProcessorOptions}
              code={pairingCode}
              qr={pairingQr}
              pending={pending}
              onChangeProcessor={onChangeHomeKitProcessor}
              onPair={onPairHomeKit}
              onStopPairing={onStopHomeKitPairing}
              onReset={onResetHomeKit}
            />
          )}
        </CameraHomeKitCard>
      )}

      <CameraRelatedControls items={relatedControls} pending={pending} onAction={onRelatedAction} />

      <Stack gapPx={8} style={surfaceCardStyle}>
        <Text size={13} weight={600} style={inkText}>
          Visibility
        </Text>
        {drawerButton(
          'camera-toggle-home',
          hiddenHome ? 'Show on Home view' : 'Hide from Home view',
          hiddenHome ? 'eye' : 'eye-off',
          onToggleHomeVisibility,
        )}
        {drawerButton(
          'camera-toggle-app',
          hiddenApp ? 'Restore to Haus' : 'Hide from Haus',
          hiddenApp ? 'eye' : 'eye-off',
          onToggleAppVisibility,
        )}
      </Stack>

      <CameraMetadata rows={metadata} />
    </Stack>
  );
}
