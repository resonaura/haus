/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MEDIA_API_PATHS,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  type IntercomMode,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
} from '@haus/core/media';
import { projectUniversalMediaFromSnapshot } from '@haus/ha/media';
import type { ActiveIntercomUiSession, UniversalMediaWorkspaceProps } from '@haus/ui/components';
import { useAirPlayPairingController } from './airplay-pairing.js';
import {
  attachPttWindowSafetyRelease,
  clampVolumePct,
  filterActiveLocalVolumes,
  invokeStartIntercomSession,
  mergeNowPlayingSessionsWithHubRoute,
  recordExpiringLocalVolume,
} from './helpers.js';
import {
  applyDeviceVolumeControl,
  buildMediaConfigHandlers,
  buildSystemDriverWorkspaceProps,
  dispatchSafeSpeakerTestTone,
  dispatchStopIntercom,
  dispatchUnifiedSessionCommand,
  emitIntercomPttHeartbeat,
  executeStartHubRoute,
  formatRouteDisplayLabel,
  requestMicrophoneAccess,
  resolveDeviceProtocolHint,
} from './route-helpers.js';
import {
  useMicrophonePermission,
  type UniversalMediaControllerResult,
  type UniversalMediaRuntime,
} from './runtime.js';
import { useMediaSyncBluetoothCalibration } from './sync-hooks.js';

export function useUniversalMediaController(
  runtime: UniversalMediaRuntime,
): UniversalMediaControllerResult {
  const latest = useRef(runtime);
  latest.current = runtime;

  const [selectedDeviceIds, setSelectedDeviceIds] = useState<readonly string[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | undefined>();
  const [activeRouteId, setActiveRouteId] = useState<string | undefined>();
  const [activeRouteLabel, setActiveRouteLabel] = useState<string | undefined>();
  const [activeRouteVolumePct, setActiveRouteVolumePct] = useState<number>(
    SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  );
  const [activeRouteMuted, setActiveRouteMuted] = useState<boolean>(false);
  const [routeError, setRouteError] = useState<string | undefined>();
  const selectedDeviceIdsRef = useRef<readonly string[]>([]);
  selectedDeviceIdsRef.current = selectedDeviceIds;
  const activeRouteIdRef = useRef<string | undefined>(undefined);
  activeRouteIdRef.current = activeRouteId;
  const routeOpSeqRef = useRef(0);
  const [protocolOverrides, setProtocolOverrides] = useState<Record<string, MediaProtocolId>>({});
  const [localVolumes, setLocalVolumes] = useState<
    Record<string, { value: number; expiresAt: number }>
  >({});
  const [activeIntercom, setActiveIntercom] = useState<ActiveIntercomUiSession | undefined>();
  const [micPermissionGranted, setMicPermissionGranted] = useMicrophonePermission(
    runtime.checkMicrophonePermission,
  );
  const [authorizedNearbyIds, setAuthorizedNearbyIds] = useState<readonly string[]>([]);

  const projection = useMemo(
    () =>
      projectUniversalMediaFromSnapshot(runtime.snapshot, runtime.preferences, {
        ...(runtime.hubId ? { hubId: runtime.hubId } : {}),
        ...(runtime.hubName ? { hubName: runtime.hubName } : {}),
        protocolOverrides,
      }),
    [protocolOverrides, runtime.hubId, runtime.hubName, runtime.preferences, runtime.snapshot],
  );

  const mergedVolumes = useMemo(
    () => filterActiveLocalVolumes(projection.deviceVolumesPct, localVolumes),
    [localVolumes, projection.deviceVolumesPct],
  );

  const reportError = useCallback((err: unknown) => {
    latest.current.onError?.(err);
  }, []);
  const clearRouteError = useCallback(() => setRouteError(undefined), []);
  const { airplayPairing, handleRouteOrToneError } = useAirPlayPairingController({
    devices: projection.devices,
    requestHub: runtime.requestHub,
    clearRouteError,
  });

  const startHubRoute = useCallback(
    async (
      deviceIds: readonly string[],
      label: string,
      groupId?: string,
      sourceKind: 'home-device' | 'client-system-audio' = 'home-device',
    ) => {
      const opSeq = ++routeOpSeqRef.current;
      await executeStartHubRoute(
        { opSeq, deviceIds, label, groupId, sourceKind },
        {
          requestHub: latest.current.requestHub,
          isSystemAudioDefault: () => Boolean(latest.current.systemDriverStatus?.isDefaultOutput),
          getActiveRouteId: () => activeRouteIdRef.current,
          setActiveRouteId: (id) => {
            activeRouteIdRef.current = id;
            setActiveRouteId(id);
          },
          setActiveRouteLabel,
          setActiveRouteVolumePct,
          setActiveRouteMuted,
          clearSelection: () => {
            selectedDeviceIdsRef.current = [];
            setSelectedDeviceIds([]);
            setSelectedGroupId(undefined);
          },
          setRouteError,
          onActiveRouteChange: latest.current.onActiveRouteChange,
          onAirPlayPairingRequired: (detail, sinkErrors) =>
            handleRouteOrToneError(
              detail,
              deviceIds,
              () => {
                selectedDeviceIdsRef.current = deviceIds;
                setSelectedDeviceIds(deviceIds);
                setSelectedGroupId(groupId);
                void startHubRoute(deviceIds, label, groupId, sourceKind);
              },
              sinkErrors,
            ),
          reportError,
          isLatestOp: (seq) => seq === routeOpSeqRef.current,
        },
      );
    },
    [handleRouteOrToneError, reportError],
  );

  const onMasterVolume = useCallback(
    (volumePct: number) => {
      const safe = clampVolumePct(volumePct);
      setActiveRouteVolumePct(safe);
      const rid = activeRouteIdRef.current;
      if (rid && latest.current.requestHub) {
        void latest.current
          .requestHub('POST', MEDIA_API_PATHS.routeVolume(rid), { volumePct: safe })
          .catch(reportError);
      }
    },
    [reportError],
  );

  const onMasterMute = useCallback(
    (muted: boolean) => {
      setActiveRouteMuted(muted);
      const rid = activeRouteIdRef.current;
      if (rid && latest.current.requestHub) {
        void latest.current
          .requestHub('POST', MEDIA_API_PATHS.routeMute(rid), { muted })
          .catch(reportError);
      }
    },
    [reportError],
  );

  const onEmergencyStop = useCallback(() => {
    routeOpSeqRef.current += 1;
    selectedDeviceIdsRef.current = [];
    setSelectedDeviceIds([]);
    setSelectedGroupId(undefined);
    activeRouteIdRef.current = undefined;
    setActiveRouteId(undefined);
    setActiveRouteLabel(undefined);
    setActiveRouteMuted(true);
    setRouteError(undefined);
    latest.current.onActiveRouteChange?.(undefined);
    if (latest.current.requestHub) {
      void latest.current.requestHub('POST', MEDIA_API_PATHS.emergencyStop, {}).catch(reportError);
    }
  }, [reportError]);

  const dispatchSessionCommand = useCallback(
    (
      sessionId: string,
      command: 'play-pause' | 'next' | 'previous' | 'stop' | 'volume' | 'mute' | 'seek',
      val?: number | boolean,
    ) =>
      dispatchUnifiedSessionCommand({
        sessionId,
        command,
        val,
        activeRouteId: activeRouteIdRef.current,
        sessions: projection.nowPlayingSessions,
        snapshot: latest.current.snapshot,
        call: latest.current.call,
        onMasterVolume,
        onMasterMute,
        onStopActiveRoute: () => {
          selectedDeviceIdsRef.current = [];
          setSelectedDeviceIds([]);
          setSelectedGroupId(undefined);
          void startHubRoute([], 'Haus Audio');
        },
        reportError,
      }),
    [onMasterMute, onMasterVolume, projection.nowPlayingSessions, reportError, startHubRoute],
  );

  const onToggleDevice = useCallback(
    (deviceId: string) => {
      setSelectedGroupId(undefined);
      const cur = selectedDeviceIdsRef.current;
      const next = cur.includes(deviceId)
        ? cur.filter((id) => id !== deviceId)
        : [...cur, deviceId];
      selectedDeviceIdsRef.current = next;
      setSelectedDeviceIds(next);
      void startHubRoute(next, formatRouteDisplayLabel(projection.devices, next));
    },
    [projection.devices, startHubRoute],
  );

  const onSelectGroup = useCallback(
    (groupId: string | undefined) => {
      setSelectedGroupId(groupId);
      if (!groupId) {
        selectedDeviceIdsRef.current = [];
        setSelectedDeviceIds([]);
        void startHubRoute([], 'Haus Audio');
        return;
      }
      const group = projection.savedGroups.find((g) => g.id === groupId);
      if (!group) return;
      const memberIds = group.members.map((m) => m.physicalDeviceId);
      selectedDeviceIdsRef.current = memberIds;
      setSelectedDeviceIds(memberIds);
      void startHubRoute(memberIds, group.name, group.id);
    },
    [projection.savedGroups, startHubRoute],
  );

  const onPlayEverywhere = useCallback(() => {
    const allHomeSpeakers = projection.devices
      .filter(
        (d: PhysicalMediaDevice) => d.supportsSpeaker && d.available && d.scope !== 'client-local',
      )
      .map((d) => d.id);
    setSelectedGroupId(undefined);
    selectedDeviceIdsRef.current = allHomeSpeakers;
    setSelectedDeviceIds(allHomeSpeakers);
    void startHubRoute(allHomeSpeakers, 'Everywhere');
  }, [projection.devices, startHubRoute]);

  const onDeviceVolume = useCallback(
    (deviceId: string, volumePct: number) =>
      applyDeviceVolumeControl({
        deviceId,
        volumePct,
        activeRouteId: activeRouteIdRef.current,
        selectedDeviceIds: selectedDeviceIdsRef.current,
        devices: projection.devices,
        snapshot: latest.current.snapshot,
        setLocalVolume: (id, value) => recordExpiringLocalVolume(setLocalVolumes, id, value),
        requestHub: latest.current.requestHub,
        call: latest.current.call,
        reportError,
      }),
    [projection.devices, reportError],
  );

  const onOverrideProtocol = useCallback(
    (deviceId: string, protocol: MediaProtocolId | undefined) => {
      setProtocolOverrides((prev) => {
        const next = { ...prev };
        if (protocol) next[deviceId] = protocol;
        else delete next[deviceId];
        return next;
      });
    },
    [],
  );

  const onSaveGroup = useCallback(
    (group: SavedMediaGroup) => {
      latest.current.savePreferences({
        mediaGroups: { ...latest.current.preferences.mediaGroups, [group.id]: group },
      });
      if (selectedGroupId === group.id) {
        const memberIds = group.members.map((m) => m.physicalDeviceId);
        selectedDeviceIdsRef.current = memberIds;
        setSelectedDeviceIds(memberIds);
        void startHubRoute(memberIds, group.name, group.id);
      }
    },
    [selectedGroupId, startHubRoute],
  );

  const onTestChannelTone = useCallback(
    (targetDeviceId: string, role: string) => {
      void dispatchSafeSpeakerTestTone({
        targetDeviceId,
        role,
        devices: projection.devices,
        requestHub: latest.current.requestHub,
        call: latest.current.call,
        onAirPlayPairingRequired: (detail) =>
          handleRouteOrToneError(detail, [targetDeviceId], () =>
            onTestChannelTone(targetDeviceId, role),
          ),
        reportError,
      });
    },
    [handleRouteOrToneError, projection.devices, reportError],
  );
  const configHandlers = useMemo(
    () =>
      buildMediaConfigHandlers({
        getRuntime: () => latest.current,
        fallbackConfig: projection.receiverConfig,
        reportError,
      }),
    [projection.receiverConfig, reportError],
  );

  const onStartIntercom = useCallback(
    (destinationIds: readonly string[], mode: IntercomMode) => {
      void invokeStartIntercomSession({
        destinationIds,
        mode,
        micPermissionGranted,
        requestMicrophonePermission: latest.current.requestMicrophonePermission,
        requestHub: latest.current.requestHub,
        setMicPermissionGranted,
        setActiveIntercom,
      }).catch(reportError);
    },
    [micPermissionGranted, reportError],
  );

  const sendPttHeartbeat = useCallback(
    (pttPressed: boolean) =>
      emitIntercomPttHeartbeat({
        current: activeIntercom,
        pttPressed,
        micPermissionGranted,
        setActiveIntercom,
        requestHub: latest.current.requestHub,
        reportError,
      }),
    [activeIntercom, micPermissionGranted, reportError],
  );

  useEffect(() => {
    if (!activeIntercom?.microphoneActive) return;
    return attachPttWindowSafetyRelease(() => sendPttHeartbeat(false));
  }, [activeIntercom?.microphoneActive, sendPttHeartbeat]);

  const onAuthorizeNearby = useCallback(
    (deviceId: string) => {
      setAuthorizedNearbyIds((prev) => (prev.includes(deviceId) ? prev : [...prev, deviceId]));
      if (latest.current.requestHub) {
        void latest.current
          .requestHub('POST', MEDIA_API_PATHS.nearbyAuthorize, { deviceId })
          .catch(reportError);
      }
    },
    [reportError],
  );

  const rooms = useMemo(
    () => runtime.snapshot.areas.map((a) => ({ id: a.area_id, name: a.name })),
    [runtime.snapshot.areas],
  );
  const syncAndCal = useMediaSyncBluetoothCalibration({
    activeRouteId,
    requestHub: runtime.requestHub,
    encodeQr: runtime.encodeQr,
    onError: reportError,
  });

  const mergedSessions = useMemo(
    () =>
      mergeNowPlayingSessionsWithHubRoute({
        projectionSessions: projection.nowPlayingSessions,
        activeRouteId,
        activeRouteLabel,
        activeRouteVolumePct,
        activeRouteMuted,
        destinationDeviceIds: selectedDeviceIds,
        primaryProtocol: resolveDeviceProtocolHint(projection.devices, selectedDeviceIds),
      }),
    [
      activeRouteId,
      activeRouteLabel,
      activeRouteMuted,
      activeRouteVolumePct,
      projection.devices,
      projection.nowPlayingSessions,
      selectedDeviceIds,
    ],
  );

  const workspaceProps: UniversalMediaWorkspaceProps = {
    ...syncAndCal,
    nowPlayingSessions: mergedSessions,
    devices: projection.devices,
    deviceProfiles: projection.deviceProfiles,
    savedGroups: projection.savedGroups,
    selectedDeviceIds,
    ...(selectedGroupId ? { selectedGroupId } : {}),
    ...(routeError ? { interruptedReason: routeError } : {}),
    deviceVolumesPct: mergedVolumes,
    activeRouteVolumePct,
    activeRouteMuted,
    authorizedNearbyIds,
    intercomEndpoints: projection.intercomEndpoints,
    ...(activeIntercom ? { activeIntercom } : {}),
    microphonePermissionGranted: micPermissionGranted,
    receiverConfig: projection.receiverConfig,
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
    ...buildSystemDriverWorkspaceProps({
      systemDriverStatus: runtime.systemDriverStatus,
      firstTimeHausAudioPrompt: runtime.firstTimeHausAudioPrompt,
      onInstallSystemDriver: runtime.onInstallSystemDriver,
      onSelectSystemAudioAsDefault: runtime.onSelectSystemAudioAsDefault,
      restorePreviousOsOutput: runtime.restorePreviousOsOutput,
      reportError,
    }),
    onSessionPlayPause: (id) => dispatchSessionCommand(id, 'play-pause'),
    onSessionNext: (id) => dispatchSessionCommand(id, 'next'),
    onSessionPrevious: (id) => dispatchSessionCommand(id, 'previous'),
    onSessionStop: (id) => dispatchSessionCommand(id, 'stop'),
    onSessionSeek: (id, posSec) => dispatchSessionCommand(id, 'seek', posSec),
    onSessionVolume: (id, vol) => dispatchSessionCommand(id, 'volume', vol),
    onSessionMute: (id, muted) => dispatchSessionCommand(id, 'mute', muted),
    onSaveGroup,
    onSaveDeviceProfile: configHandlers.onSaveDeviceProfile,
    onTestChannelTone,
    onTestPhysicalOutput: (outputId, role = 'MONO') =>
      onTestChannelTone(`physical:${outputId}`, role),
    onRequestMicPermission: () =>
      requestMicrophoneAccess({
        requestMicrophonePermission: latest.current.requestMicrophonePermission,
        setMicPermissionGranted,
        reportError,
      }),
    onStartIntercom,
    onEngagePushToTalk: () => sendPttHeartbeat(true),
    onReleasePushToTalk: () => sendPttHeartbeat(false),
    onToggleMuteIntercom: (muted) =>
      setActiveIntercom((cur) =>
        cur ? { ...cur, muted, microphoneActive: !muted && cur.microphoneActive } : cur,
      ),
    onEndIntercom: () =>
      dispatchStopIntercom({
        callId: activeIntercom?.callId,
        setActiveIntercom,
        requestHub: latest.current.requestHub,
        reportError,
      }),
    onEmergencyStopIntercom: () =>
      dispatchStopIntercom({
        emergency: true,
        setActiveIntercom,
        requestHub: latest.current.requestHub,
        reportError,
      }),
    onSaveReceiverConfig: configHandlers.onSaveReceiverConfig,
    onRenameHub: configHandlers.onRenameHub,
    airplayPairing,
  };

  return { projection, workspaceProps };
}

export type { UniversalMediaControllerResult, UniversalMediaRuntime } from './runtime.js';
