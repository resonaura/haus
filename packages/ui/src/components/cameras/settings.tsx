/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { pct } from '../../ir/geometry.js';
import { Button, HausSwitch, Row, Select, Stack, Text } from '../../primitives/index.js';
import type {
  CameraTalkbackDestinationConfig,
  CameraTalkbackDestinationMode,
} from '@haus/core/media';
import type {
  ActivityPerformanceProfile,
  ActivityTargetKind,
  CameraControl,
} from '@haus/core/transport';
import { CameraRelatedControls, CameraMetadata, type CameraControlAction } from './parameters.js';
import {
  CameraRecordingSettings,
  CameraLightSettings,
  surfaceCardStyle,
  inkText,
} from './settings-controls.js';
import { CameraHomeKitCard, CameraHomeKitActions, type CameraHomeKitQrData } from './homekit.js';
import { UiIcon } from '../icon.js';

export interface CameraTalkbackDestinationCardProps {
  readonly destination: CameraTalkbackDestinationConfig;
  readonly hubOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly speakerOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly pending?: boolean;
  readonly onChange: (next: CameraTalkbackDestinationConfig) => void;
}

export function CameraTalkbackDestinationCard({
  destination,
  hubOptions,
  speakerOptions,
  pending = false,
  onChange,
}: CameraTalkbackDestinationCardProps) {
  return (
    <Stack id="camera-talkback-destination" gapPx={10} style={surfaceCardStyle}>
      <Text size={13} weight={600} style={inkText}>
        Talkback & Intercom Speaker
      </Text>
      <Select<CameraTalkbackDestinationMode>
        id="camera-talkback-mode"
        aria-label="Talkback output speaker"
        value={destination.mode}
        disabled={pending}
        items={[
          { value: 'camera-native', label: 'Camera built-in speaker' },
          { value: 'haus-hub', label: 'Nearby Haus Hub speaker' },
          { value: 'media-endpoint', label: 'Home speaker or display' },
          { value: 'combined-camera-and-hub', label: 'Camera + Haus Hub together' },
        ]}
        onChange={(val) =>
          onChange({
            ...destination,
            mode: val,
          })
        }
      />
      {(destination.mode === 'haus-hub' || destination.mode === 'combined-camera-and-hub') &&
        hubOptions &&
        hubOptions.length > 0 && (
          <Select
            id="camera-talkback-hub-select"
            aria-label="Target Haus Hub for talkback"
            value={destination.targetHubId ?? hubOptions[0]?.value ?? ''}
            disabled={pending}
            items={hubOptions}
            onChange={(targetHubId) => onChange({ ...destination, targetHubId })}
          />
        )}
      {destination.mode === 'media-endpoint' && speakerOptions && speakerOptions.length > 0 && (
        <Select
          id="camera-talkback-speaker-select"
          aria-label="Target speaker for talkback"
          value={destination.targetDeviceId ?? speakerOptions[0]?.value ?? ''}
          disabled={pending}
          items={speakerOptions}
          onChange={(targetDeviceId) => onChange({ ...destination, targetDeviceId })}
        />
      )}
      <Row justify="between" align="center" gapPx={10} style={{ layout: { width: pct(100) } }}>
        <Text size={11.5} style={inkText}>
          Allow camera microphone in Intercom
        </Text>
        <HausSwitch
          id="camera-talkback-mic-consent"
          aria-label="Allow camera microphone in Intercom"
          checked={destination.cameraMicAuthorized}
          disabled={pending}
          onChange={(cameraMicAuthorized) => onChange({ ...destination, cameraMicAuthorized })}
        />
      </Row>
    </Stack>
  );
}

export function CameraSettingsPanel({
  settingsLoaded,
  recordingEnabled,
  activityAssistEnabled,
  activityAssistMode,
  activityAssistSupported,
  activityAssistProcessor,
  activityAssistProcessors,
  activityAssistStatus,
  activityAssistTargets,
  activityAssistRecognizePeople,
  activityAssistProfile,
  onChangeActivityProcessor,
  onChangeActivityTargets,
  onChangeActivityRecognizePeople,
  onChangeActivityProfile,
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
  talkbackDestination,
  talkbackHubOptions,
  talkbackSpeakerOptions,
  onChangeTalkbackDestination,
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
  readonly activityAssistProcessor?: string;
  readonly activityAssistProcessors?: readonly {
    value: string;
    label: string;
    disabled?: boolean;
  }[];
  readonly activityAssistStatus?: string;
  readonly activityAssistTargets?: readonly ActivityTargetKind[];
  readonly activityAssistRecognizePeople?: boolean;
  readonly activityAssistProfile?: ActivityPerformanceProfile;
  readonly onChangeActivityProcessor?: (processor: string) => void;
  readonly onChangeActivityTargets?: (targets: ActivityTargetKind[]) => void;
  readonly onChangeActivityRecognizePeople?: (enabled: boolean) => void;
  readonly onChangeActivityProfile?: (profile: ActivityPerformanceProfile) => void;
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
  readonly talkbackDestination?: CameraTalkbackDestinationConfig;
  readonly talkbackHubOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly talkbackSpeakerOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly onChangeTalkbackDestination?: (next: CameraTalkbackDestinationConfig) => void;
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
        activityAssistProcessor={activityAssistProcessor}
        activityAssistProcessors={activityAssistProcessors}
        activityAssistStatus={activityAssistStatus}
        activityAssistTargets={activityAssistTargets}
        activityAssistRecognizePeople={activityAssistRecognizePeople}
        activityAssistProfile={activityAssistProfile}
        onChangeActivityProcessor={onChangeActivityProcessor}
        onChangeActivityTargets={onChangeActivityTargets}
        onChangeActivityRecognizePeople={onChangeActivityRecognizePeople}
        onChangeActivityProfile={onChangeActivityProfile}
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

      {talkbackDestination && onChangeTalkbackDestination && (
        <CameraTalkbackDestinationCard
          destination={talkbackDestination}
          hubOptions={talkbackHubOptions}
          speakerOptions={talkbackSpeakerOptions}
          pending={pending}
          onChange={onChangeTalkbackDestination}
        />
      )}

      <Stack gapPx={8} style={surfaceCardStyle}>
        <Text size={13} weight={600} style={inkText}>
          Visibility
        </Text>
        <Button
          id="camera-toggle-home"
          fullWidth
          variant="plain"
          icon={<UiIcon name={hiddenHome ? 'eye' : 'eye-off'} size={15} />}
          onPress={onToggleHomeVisibility}
        >
          {hiddenHome ? 'Show on Home view' : 'Hide from Home view'}
        </Button>
        <Button
          id="camera-toggle-app"
          fullWidth
          variant="plain"
          icon={<UiIcon name={hiddenApp ? 'eye' : 'eye-off'} size={15} />}
          onPress={onToggleAppVisibility}
        >
          {hiddenApp ? 'Restore to Haus' : 'Hide from Haus'}
        </Button>
      </Stack>

      <CameraMetadata rows={metadata} />
    </Stack>
  );
}
