/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  CHANNEL_LAYOUT_ROLES,
  type CalibrationCaptureMode,
  type CalibrationSessionSnapshot,
  type DeviceAudioProfile,
  type HubMediaReceiverConfig,
  type IntercomEndpointDescriptor,
  type IntercomMode,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type PlaybackModeId,
  type SavedMediaGroup,
  type SpeakerRole,
  type UnifiedNowPlayingSession,
} from '@haus/core/media';
import { useEffect, useMemo, useState } from 'react';
import { colorToken, corners, insets, pct } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Row, SegmentedControl, Stack, Text } from '../../primitives/index.js';
import { createSpring, prefersReducedMotion } from '../../primitives/kit/spring.js';
import { SystemAudioBanner } from './driver-banner.js';
import type { UiIconName } from '../icons.js';
import { AirPlayPairingBanner, type AirPlayPairingUiControl } from './airplay-pairing.js';
import { BluetoothAudioPanel, type BluetoothAudioUiState } from './bluetooth-panel.js';
import { AcousticCalibrationWizard, type CalibrationQrSvgData } from './calibration-wizard.js';
import { MediaDestinationPicker } from './destination-picker.js';
import { AudioGroupStudio } from './group-studio.js';
import { IntercomWorkspacePanel, type ActiveIntercomUiSession } from './intercom-panel.js';
import { isActiveNowPlayingState, NowPlayingSessionCard } from './now-playing.js';
import {
  HubReceiverSettingsPanel,
  type HubPhysicalAudioDeviceChoice,
} from './receiver-settings.js';
import { SurroundStage3d } from './stage-3d/index.js';
import { MediaSyncStatusBar, type GroupSyncUiTelemetry } from './sync-status.js';

export type MediaWorkspaceTab =
  'now-playing' | 'destinations' | 'groups' | 'bluetooth' | 'intercom' | 'receivers';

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
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
  readonly savedGroups: readonly SavedMediaGroup[];
  readonly physicalOutputs?: readonly HubPhysicalAudioDeviceChoice[];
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
  readonly onSaveDeviceProfile?: (profile: DeviceAudioProfile) => void;
  readonly onTestChannelTone?: (deviceId: string, role: SpeakerRole) => void;
  readonly onTestPhysicalOutput?: (outputDeviceId: string, role?: SpeakerRole) => void;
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
  readonly onStartCalibration?: (
    mode: CalibrationCaptureMode,
    deviceIds?: readonly string[],
  ) => void;
  readonly onCancelCalibration?: () => void;
  readonly onCopyText?: (text: string) => void;
  readonly airplayPairing?: AirPlayPairingUiControl;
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
    deviceProfiles,
    savedGroups,
    physicalOutputs,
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
    onSaveDeviceProfile,
    onTestChannelTone,
    onTestPhysicalOutput,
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
    airplayPairing,
  } = props;
  const [tab, setTab] = useState<MediaWorkspaceTab>(
    firstTimeHausAudioPrompt ? 'destinations' : initialTab,
  );
  const [panelOpacity, setPanelOpacity] = useState(1);
  const [showCalibration, setShowCalibration] = useState(false);
  const [calMode, setCalMode] = useState<CalibrationCaptureMode>('mobile-browser');
  const [previewSelectedRole, setPreviewSelectedRole] = useState<SpeakerRole>('FL');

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
    const spring = createSpring(0.84, 340, 28, (v) =>
      setPanelOpacity(Math.min(1, Math.max(0.8, v))),
    );
    spring.set(1);
    return () => spring.stop();
  }, [tab]);

  const activeSessions = useMemo(
    () => nowPlayingSessions.filter((s) => isActiveNowPlayingState(s.state)),
    [nowPlayingSessions],
  );
  const speakerDevices = useMemo(() => devices.filter((d) => d.supportsSpeaker), [devices]);
  const activeSpatialGroup = useMemo(() => {
    const grpId = selectedGroupId ?? activeSessions.find((s) => s.groupId)?.groupId;
    if (!grpId) return undefined;
    const found = savedGroups.find((g) => g.id === grpId);
    if (!found || (found.mode !== 'stereo-pair' && found.mode !== 'surround')) return undefined;
    return found;
  }, [activeSessions, savedGroups, selectedGroupId]);

  const activeSpatialRoles = useMemo<readonly SpeakerRole[]>(() => {
    if (!activeSpatialGroup) return [];
    if (activeSpatialGroup.mode === 'stereo-pair') return ['FL', 'FR'];
    return activeSpatialGroup.layout !== 'custom'
      ? CHANNEL_LAYOUT_ROLES[activeSpatialGroup.layout]
      : ['FL', 'FR'];
  }, [activeSpatialGroup]);

  const activeSpatialAssignments = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of activeSpatialGroup?.members ?? []) {
      for (const r of m.assignedRoles ?? []) map[r] = m.physicalDeviceId;
    }
    return map;
  }, [activeSpatialGroup]);

  const activeSpatialRouteId = activeSessions.find(
    (s) => s.groupId && s.groupId === activeSpatialGroup?.id,
  )?.sessionId;

  return (
    <Stack
      id="universal-media-workspace"
      gapPx={10}
      style={{ layout: { width: pct(100) }, opacity: panelOpacity }}
    >
      <SystemAudioBanner
        systemDriverStatus={systemDriverStatus}
        onInstallSystemDriver={onInstallSystemDriver}
        onSelectSystemAudioAsDefault={onSelectSystemAudioAsDefault}
        onRestorePreviousOsOutput={onRestorePreviousOsOutput}
      />
      <Row
        role="tablist"
        ariaLabel="Media and Intercom sections"
        gapPx={6}
        wrap
        style={{ layout: { width: pct(100) } }}
      >
        <SegmentedControl
          size="lg"
          value={tab}
          onChange={(t) => setTab(t)}
          items={TABS.map((t) => ({ label: t.label, value: t.id }))}
        />
      </Row>

      {airplayPairing?.prompt && <AirPlayPairingBanner control={airplayPairing} />}

      {(tab === 'now-playing' || tab === 'destinations') && activeSpatialGroup && (
        <SurroundStage3d
          activeRoles={activeSpatialRoles}
          speakerDevices={speakerDevices}
          deviceProfiles={deviceProfiles}
          selectedRole={
            activeSpatialRoles.includes(previewSelectedRole)
              ? previewSelectedRole
              : (activeSpatialRoles[0] ?? 'FL')
          }
          roleAssignments={activeSpatialAssignments}
          activeRouteId={activeSpatialRouteId}
          heightPx={230}
          onSelectRole={setPreviewSelectedRole}
          {...(onTestChannelTone ? { onTestSpeaker: onTestChannelTone } : {})}
        />
      )}

      {tab === 'now-playing' && (
        <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
          {activeSessions.length > 0 ? (
            activeSessions.map((session) => (
              <NowPlayingSessionCard
                key={session.sessionId}
                session={session}
                onPlayPause={
                  onSessionPlayPause ? () => onSessionPlayPause(session.sessionId) : undefined
                }
                onNext={onSessionNext ? () => onSessionNext(session.sessionId) : undefined}
                onPrevious={
                  onSessionPrevious ? () => onSessionPrevious(session.sessionId) : undefined
                }
                onStop={onSessionStop ? () => onSessionStop(session.sessionId) : undefined}
                onSeek={
                  onSessionSeek ? (posSec) => onSessionSeek(session.sessionId, posSec) : undefined
                }
                onVolume={
                  onSessionVolume ? (vol) => onSessionVolume(session.sessionId, vol) : undefined
                }
                onToggleMute={
                  onSessionMute ? (m) => onSessionMute(session.sessionId, m) : undefined
                }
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
                Start music on any speaker, Apple TV, Chromecast, or select Haus Audio in your
                system sound menu to stream anywhere in the home.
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
            if (calibrationSession && calibrationSession.stage !== 'completed')
              onCancelCalibration?.();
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
            deviceProfiles={deviceProfiles}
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
            onSaveDeviceProfile={onSaveDeviceProfile}
            onTestChannelTone={onTestChannelTone}
            onAuthorizeNearby={onAuthorizeNearby}
            onRestorePreviousOsOutput={onRestorePreviousOsOutput}
            onPairAirPlayFromError={airplayPairing?.onStartFromError}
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
          deviceProfiles={deviceProfiles}
          onTestChannelTone={onTestChannelTone}
          onSaveDeviceProfile={onSaveDeviceProfile}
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

      {tab === 'receivers' && receiverConfig && onSaveReceiverConfig && (
        <HubReceiverSettingsPanel
          config={receiverConfig}
          rooms={rooms}
          physicalOutputs={physicalOutputs}
          onSave={onSaveReceiverConfig}
          onRenameHub={onRenameHub}
          onTestPhysicalOutput={onTestPhysicalOutput}
        />
      )}
    </Stack>
  );
}
