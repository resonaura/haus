/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useState } from 'react';
import type {
  CalibrationCaptureMode,
  CalibrationSessionSnapshot,
  HubMediaReceiverConfig,
  IntercomEndpointDescriptor,
  IntercomMode,
  MediaProtocolId,
  PhysicalMediaDevice,
  PlaybackModeId,
  SavedMediaGroup,
  SpeakerRole,
  UnifiedNowPlayingSession,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton, Pressable, Row, Stack, Text } from '../../primitives/index.js';
import { createSpring, prefersReducedMotion } from '../../primitives/kit/spring.js';
import { UiIcon } from '../icon.js';
import type { UiIconName } from '../icons.js';
import { BluetoothAudioPanel, type BluetoothAudioUiState } from './bluetooth-panel.js';
import { AcousticCalibrationWizard, type CalibrationQrSvgData } from './calibration-wizard.js';
import { MediaDestinationPicker } from './destination-picker.js';
import { AudioGroupStudio } from './group-studio.js';
import { IntercomWorkspacePanel, type ActiveIntercomUiSession } from './intercom-panel.js';
import { isActiveNowPlayingState, NowPlayingSessionCard } from './now-playing.js';
import { HubReceiverSettingsPanel } from './receiver-settings.js';
import { MediaSyncStatusBar, type GroupSyncUiTelemetry } from './sync-status.js';

export type MediaWorkspaceTab = 'now-playing' | 'destinations' | 'groups' | 'bluetooth' | 'intercom' | 'receivers';

export interface SystemDriverUiStatus {
  readonly platform: string;
  readonly state: string;
  readonly coreAudioPresent: boolean;
  readonly isDefaultOutput: boolean;
  readonly lastError?: string;
  readonly capture?: import('@haus/core/media').NativeDriverPcmDiagnostics;
}

export interface UniversalMediaWorkspaceProps {
  readonly initialTab?: MediaWorkspaceTab;
  readonly systemDriverStatus?: SystemDriverUiStatus;
  readonly onInstallSystemDriver?: () => void;
  readonly onSelectSystemAudioAsDefault?: () => void;
  readonly nowPlayingSessions: readonly UnifiedNowPlayingSession[];
  readonly devices: readonly PhysicalMediaDevice[];
  readonly savedGroups: readonly SavedMediaGroup[];
  readonly selectedDeviceIds: readonly string[];
  readonly selectedGroupId?: string;
  readonly deviceVolumesPct?: Readonly<Record<string, number>>;
  readonly activeRouteVolumePct?: number;
  readonly activeRouteMuted?: boolean;
  readonly authorizedNearbyIds?: readonly string[];
  readonly firstTimeHausAudioPrompt?: boolean;
  readonly interruptedReason?: string;
  readonly canRestorePreviousOsOutput?: boolean;
  readonly intercomEndpoints: readonly IntercomEndpointDescriptor[];
  readonly activeIntercom?: ActiveIntercomUiSession;
  readonly microphonePermissionGranted?: boolean;
  readonly receiverConfig?: HubMediaReceiverConfig;
  readonly rooms?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly onToggleDevice: (deviceId: string) => void;
  readonly onSelectGroup: (groupId: string | undefined) => void;
  readonly onPlayEverywhere?: () => void;
  readonly onDeviceVolume?: (deviceId: string, volumePct: number) => void;
  readonly onMasterVolume?: (volumePct: number) => void;
  readonly onMasterMute?: (muted: boolean) => void;
  readonly onEmergencyStop?: () => void;
  readonly onOverrideProtocol?: (deviceId: string, protocol: MediaProtocolId | undefined) => void;
  readonly onAuthorizeNearby?: (deviceId: string) => void;
  readonly onRestorePreviousOsOutput?: () => void;
  readonly onSessionPlayPause?: (sessionId: string) => void;
  readonly onSessionNext?: (sessionId: string) => void;
  readonly onSessionPrevious?: (sessionId: string) => void;
  readonly onSessionStop?: (sessionId: string) => void;
  readonly onSessionSeek?: (sessionId: string, positionSec: number) => void;
  readonly onSessionVolume?: (sessionId: string, volumePct: number) => void;
  readonly onSessionMute?: (sessionId: string, muted: boolean) => void;
  readonly onSaveGroup: (group: SavedMediaGroup) => void;
  readonly onTestChannelTone?: (deviceId: string, role: SpeakerRole) => void;
  readonly onRequestMicPermission?: () => void;
  readonly onStartIntercom: (destinationIds: readonly string[], mode: IntercomMode) => void;
  readonly onEngagePushToTalk?: () => void;
  readonly onReleasePushToTalk?: () => void;
  readonly onToggleMuteIntercom?: (muted: boolean) => void;
  readonly onEndIntercom?: () => void;
  readonly onEmergencyStopIntercom?: () => void;
  readonly onSaveReceiverConfig?: (config: HubMediaReceiverConfig) => void;
  readonly onRenameHub?: (hubId: string, newName: string) => void;
  readonly syncTelemetry?: GroupSyncUiTelemetry;
  readonly selectedPlaybackMode?: PlaybackModeId;
  readonly onChangePlaybackMode?: (mode: PlaybackModeId) => void;
  readonly onAdjustManualOffset?: (deviceId: string, offsetMs: number) => void;
  readonly bluetoothState?: BluetoothAudioUiState;
  readonly bluetoothScanning?: boolean;
  readonly onRefreshBluetooth?: () => void;
  readonly onToggleBluetoothScan?: (adapterId: string, enabled: boolean) => void;
  readonly onPairBluetooth?: (adapterId: string, address: string) => void;
  readonly onConnectBluetooth?: (adapterId: string, address: string) => void;
  readonly onDisconnectBluetooth?: (adapterId: string, address: string) => void;
  readonly onForgetBluetooth?: (adapterId: string, address: string) => void;
  readonly onToggleBluetoothReceiver?: (enabled: boolean) => void;
  readonly onOpenBluetoothPairingWindow?: () => void;
  readonly calibrationSession?: CalibrationSessionSnapshot;
  readonly calibrationQr?: CalibrationQrSvgData;
  readonly onStartCalibration?: (mode: CalibrationCaptureMode, deviceIds?: readonly string[]) => void;
  readonly onCancelCalibration?: () => void;
  readonly onCopyText?: (text: string) => void;
}

const TABS: ReadonlyArray<{ id: MediaWorkspaceTab; label: string; icon: UiIconName }> = [
  { id: 'now-playing', label: 'Now Playing', icon: 'music' },
  { id: 'destinations', label: 'Speakers & TV', icon: 'speaker' },
  { id: 'groups', label: 'Multiroom & Surround', icon: 'layers' },
  { id: 'bluetooth', label: 'Bluetooth', icon: 'radio' },
  { id: 'intercom', label: 'Intercom', icon: 'mic' },
  { id: 'receivers', label: 'Hub Receivers', icon: 'server' },
];

export function UniversalMediaWorkspace(props: UniversalMediaWorkspaceProps) {
  const {
    initialTab = 'now-playing',
    systemDriverStatus,
    onInstallSystemDriver,
    onSelectSystemAudioAsDefault,
    nowPlayingSessions,
    devices,
    savedGroups,
    selectedDeviceIds,
    selectedGroupId,
    deviceVolumesPct,
    activeRouteVolumePct,
    activeRouteMuted,
    authorizedNearbyIds,
    firstTimeHausAudioPrompt,
    interruptedReason,
    canRestorePreviousOsOutput,
    intercomEndpoints,
    activeIntercom,
    microphonePermissionGranted = false,
    receiverConfig,
    rooms,
    onToggleDevice,
    onSelectGroup,
    onPlayEverywhere,
    onDeviceVolume,
    onMasterVolume,
    onMasterMute,
    onEmergencyStop,
    onOverrideProtocol,
    onAuthorizeNearby,
    onRestorePreviousOsOutput,
    onSessionPlayPause,
    onSessionNext,
    onSessionPrevious,
    onSessionStop,
    onSessionSeek,
    onSessionVolume,
    onSessionMute,
    onSaveGroup,
    onTestChannelTone,
    onRequestMicPermission,
    onStartIntercom,
    onEngagePushToTalk,
    onReleasePushToTalk,
    onToggleMuteIntercom,
    onEndIntercom,
    onEmergencyStopIntercom,
    onSaveReceiverConfig,
    onRenameHub,
    syncTelemetry,
    selectedPlaybackMode,
    onChangePlaybackMode,
    onAdjustManualOffset,
    bluetoothState,
    bluetoothScanning,
    onRefreshBluetooth,
    onToggleBluetoothScan,
    onPairBluetooth,
    onConnectBluetooth,
    onDisconnectBluetooth,
    onForgetBluetooth,
    onToggleBluetoothReceiver,
    onOpenBluetoothPairingWindow,
    calibrationSession,
    calibrationQr,
    onStartCalibration,
    onCancelCalibration,
    onCopyText,
  } = props;
  const [tab, setTab] = useState<MediaWorkspaceTab>(firstTimeHausAudioPrompt ? 'destinations' : initialTab);
  const [panelOpacity, setPanelOpacity] = useState(1);
  const [showCalibration, setShowCalibration] = useState(false);
  const [calMode, setCalMode] = useState<CalibrationCaptureMode>('mobile-browser');

  useEffect(() => {
    if (firstTimeHausAudioPrompt) {
      setTab('destinations');
    }
  }, [firstTimeHausAudioPrompt]);

  useEffect(() => {
    if (prefersReducedMotion()) {
      setPanelOpacity(1);
      return;
    }
    const spring = createSpring(0.84, 340, 28, (v) => setPanelOpacity(Math.min(1, Math.max(0.8, v))));
    spring.set(1);
    return () => spring.stop();
  }, [tab]);

  const activeSessions = nowPlayingSessions.filter((s) => isActiveNowPlayingState(s.state));
  const isInstallingDriver = systemDriverStatus?.state === 'installing';
  const needsDriverInstall = systemDriverStatus && (systemDriverStatus.state === 'bundled-uninstalled' || systemDriverStatus.state === 'not-installed' || systemDriverStatus.state === 'degraded');

  const driverReadyIdle =
    Boolean(systemDriverStatus) &&
    !needsDriverInstall &&
    !isInstallingDriver &&
    !systemDriverStatus?.isDefaultOutput &&
    Boolean(systemDriverStatus?.coreAudioPresent) &&
    Boolean(onSelectSystemAudioAsDefault);

  return (
    <Stack id="universal-media-workspace" gapPx={16} style={{ layout: { width: pct(100) }, opacity: panelOpacity }}>
      {systemDriverStatus && (needsDriverInstall || isInstallingDriver || systemDriverStatus.isDefaultOutput || driverReadyIdle) && (
        <Row
          id="system-audio-driver-banner"
          justify="between"
          align="center"
          gapPx={12}
          wrap
          style={{
            layout: { width: pct(100), padding: insets(12, 14) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('border') },
            corners: corners(16),
          }}
        >
          <Stack gapPx={2} style={{ layout: { flexGrow: 1, flexShrink: 1 } }}>
            <Text size={12.5} weight={600}>
              {isInstallingDriver
                ? 'Installing Haus Audio driver…'
                : needsDriverInstall
                  ? 'Enable Haus Audio system output'
                  : systemDriverStatus.isDefaultOutput
                    ? 'Haus Audio is your system sound output'
                    : 'Haus Audio is ready'}
            </Text>
            <Text size={11} tone="muted">
              {systemDriverStatus.lastError
                ? `Last error: ${systemDriverStatus.lastError}`
                : isInstallingDriver
                  ? 'Approve the macOS administrator prompt to install HausAudio.driver into Core Audio.'
                  : needsDriverInstall
                    ? 'Install the Haus Audio driver to stream computer audio directly to any room.'
                    : systemDriverStatus.isDefaultOutput
                      ? 'Pick one or more speakers below, or restore your previous system output anytime.'
                      : 'Switch your computer output to Haus Audio to route any app to your home speakers.'}
            </Text>
            {systemDriverStatus.capture && (
              <Text id="system-audio-backend" size={10} tone="muted">
                {`Direct driver PCM · ${systemDriverStatus.capture.sampleRate} Hz · ${systemDriverStatus.capture.channels} channels · IPC ${systemDriverStatus.capture.ipcAbiVersion ?? 'unknown'}`}
              </Text>
            )}
          </Stack>
          <Row gapPx={8} align="center">
            {needsDriverInstall && onInstallSystemDriver && (
              <HausButton id="install-haus-audio-driver" size="sm" variant="primary" onPress={onInstallSystemDriver}>
                Install Driver
              </HausButton>
            )}
            {driverReadyIdle && onSelectSystemAudioAsDefault && (
              <HausButton id="select-haus-audio-output" size="sm" variant="secondary" onPress={onSelectSystemAudioAsDefault}>
                <Text size={11.5} weight={500}>
                  Route System Audio
                </Text>
              </HausButton>
            )}
            {systemDriverStatus.isDefaultOutput && onRestorePreviousOsOutput && (
              <HausButton id="restore-system-audio-output" size="sm" variant="secondary" onPress={onRestorePreviousOsOutput}>
                <Text size={11.5} weight={500}>
                  Restore OS Output
                </Text>
              </HausButton>
            )}
          </Row>
        </Row>
      )}
      <Row role="tablist" ariaLabel="Media and Intercom sections" gapPx={6} wrap style={{ layout: { width: pct(100) } }}>
        {TABS.filter((t) => t.id !== 'receivers' || Boolean(receiverConfig)).map((item) => {
          const active = tab === item.id;
          return (
            <Pressable
              key={item.id}
              id={`media-tab-${item.id}`}
              role="tab"
              ariaSelected={active}
              onActivate={() => setTab(item.id)}
              style={{
                layout: {
                  display: 'flex',
                  direction: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: px(6),
                  padding: insets(8, 13),
                },
                material: new SolidMaterial(active ? rgba(255, 255, 255, 0.14) : colorToken('surfaceSecondary')),
                border: {
                  width: 1,
                  color: active ? colorToken('border') : colorToken('borderSubtle'),
                },
                corners: corners(999, 'round'),
              }}
            >
              <UiIcon name={item.icon} size={14} />
              <Text size={12} weight={active ? 600 : 500}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </Row>

      {tab === 'now-playing' && (
        <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
          {activeSessions.length > 0 ? (
            activeSessions.map((session) => (
              <NowPlayingSessionCard
                key={session.sessionId}
                session={session}
                onPlayPause={onSessionPlayPause ? () => onSessionPlayPause(session.sessionId) : undefined}
                onNext={onSessionNext ? () => onSessionNext(session.sessionId) : undefined}
                onPrevious={onSessionPrevious ? () => onSessionPrevious(session.sessionId) : undefined}
                onStop={onSessionStop ? () => onSessionStop(session.sessionId) : undefined}
                onSeek={onSessionSeek ? (posSec) => onSessionSeek(session.sessionId, posSec) : undefined}
                onVolume={onSessionVolume ? (vol) => onSessionVolume(session.sessionId, vol) : undefined}
                onToggleMute={onSessionMute ? (m) => onSessionMute(session.sessionId, m) : undefined}
                onOpenDestinations={() => setTab('destinations')}
              />
            ))
          ) : (
            <Stack
              gapPx={6}
              style={{
                layout: { width: pct(100), padding: insets(20) },
                material: new SolidMaterial(colorToken('surfaceSecondary')),
                corners: corners(18),
              }}
            >
              <Text size={14} weight={600}>
                Nothing playing right now
              </Text>
              <Text size={12} tone="muted">
                Start music on any speaker, Apple TV, Chromecast, or select Haus Audio in your system sound menu to stream anywhere in the home.
              </Text>
            </Stack>
          )}
        </Stack>
      )}

      {(showCalibration || Boolean(calibrationSession)) && onStartCalibration && (
        <AcousticCalibrationWizard
          session={calibrationSession}
          qr={calibrationQr}
          selectedMode={calMode}
          onSelectMode={setCalMode}
          onStartSession={(mode) => onStartCalibration(mode, selectedDeviceIds)}
          onCancelSession={() => onCancelCalibration?.()}
          onClose={() => {
            setShowCalibration(false);
            if (calibrationSession && calibrationSession.stage !== 'completed') onCancelCalibration?.();
          }}
          onCopyUrl={onCopyText}
        />
      )}

      {tab === 'destinations' && (
        <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
          {(syncTelemetry || onStartCalibration) && (
            <MediaSyncStatusBar
              telemetry={syncTelemetry}
              selectedPlaybackMode={selectedPlaybackMode}
              onChangePlaybackMode={onChangePlaybackMode}
              onAdjustManualOffset={onAdjustManualOffset}
              onOpenCalibration={onStartCalibration ? () => setShowCalibration(true) : undefined}
            />
          )}
          <MediaDestinationPicker
            devices={devices}
            savedGroups={savedGroups}
            selectedDeviceIds={selectedDeviceIds}
            selectedGroupId={selectedGroupId}
            deviceVolumesPct={deviceVolumesPct}
            activeRouteVolumePct={activeRouteVolumePct}
            activeRouteMuted={activeRouteMuted}
            authorizedNearbyIds={authorizedNearbyIds}
            firstTimeHausAudioPrompt={firstTimeHausAudioPrompt}
            interruptedReason={interruptedReason}
            canRestorePreviousOsOutput={canRestorePreviousOsOutput}
            onToggleDevice={onToggleDevice}
            onSelectGroup={onSelectGroup}
            onPlayEverywhere={onPlayEverywhere}
            onOpenGroupComposer={() => setTab('groups')}
            onDeviceVolume={onDeviceVolume}
            onMasterVolume={onMasterVolume}
            onMasterMute={onMasterMute}
            onEmergencyStop={onEmergencyStop}
            onOverrideProtocol={onOverrideProtocol}
            onAuthorizeNearby={onAuthorizeNearby}
            onRestorePreviousOsOutput={onRestorePreviousOsOutput}
          />
        </Stack>
      )}

      {tab === 'bluetooth' && (
        <BluetoothAudioPanel
          state={bluetoothState}
          scanning={bluetoothScanning}
          onRefresh={onRefreshBluetooth}
          onToggleScan={onToggleBluetoothScan}
          onPairDevice={onPairBluetooth}
          onConnectDevice={onConnectBluetooth}
          onDisconnectDevice={onDisconnectBluetooth}
          onForgetDevice={onForgetBluetooth}
          onToggleReceiverEnabled={onToggleBluetoothReceiver}
          onOpenReceiverPairingWindow={onOpenBluetoothPairingWindow}
          onCalibrateDevice={
            onStartCalibration
              ? (deviceId) => {
                  setShowCalibration(true);
                  onStartCalibration(calMode, [deviceId]);
                }
              : undefined
          }
        />
      )}

      {tab === 'groups' && (
        <AudioGroupStudio
          devices={devices}
          onTestChannelTone={onTestChannelTone}
          onSaveGroup={(group) => {
            onSaveGroup(group);
            setTab('destinations');
          }}
          onCancel={() => setTab('destinations')}
        />
      )}

      {tab === 'intercom' && (
        <IntercomWorkspacePanel
          endpoints={intercomEndpoints}
          activeSession={activeIntercom}
          microphonePermissionGranted={microphonePermissionGranted}
          onRequestMicPermission={onRequestMicPermission}
          onStartSession={onStartIntercom}
          onEngagePushToTalk={onEngagePushToTalk}
          onReleasePushToTalk={onReleasePushToTalk}
          onToggleMute={onToggleMuteIntercom}
          onEndSession={onEndIntercom}
          onEmergencyStop={onEmergencyStopIntercom}
        />
      )}

      {tab === 'receivers' && receiverConfig && onSaveReceiverConfig && <HubReceiverSettingsPanel config={receiverConfig} rooms={rooms} onSave={onSaveReceiverConfig} onRenameHub={onRenameHub} />}
    </Stack>
  );
}
