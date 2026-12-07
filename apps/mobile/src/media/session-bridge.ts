/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  MEDIA_API_PATHS,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  type DeviceAudioProfile,
  type HubMediaReceiverConfig,
  type IntercomMode,
  type MediaProtocolId,
  type SavedMediaGroup,
} from '@haus/core/media';
import { defaults, type Preferences } from '@haus/core/preferences';
import { buildMediaSessionAction, projectUniversalMediaFromSnapshot } from '@haus/ha/media';
import type { HausAction, Snapshot } from '@haus/ha/types';
import type { ActiveIntercomUiSession, UniversalMediaWorkspaceProps } from '@haus/ui/components';
import {
  checkMobileMicrophonePermission,
  requestMobileMicrophonePermission,
} from '../../modules/haus-audio/src/index.js';
import { createMobileTestToneHandlers } from './test-tone.js';

export interface MobileMediaBridgeState {
  readonly snapshot: Snapshot | null;
  readonly preferences: Preferences;
  readonly triggerActions?: (actions: readonly HausAction[]) => Promise<void>;
  readonly patchPreferences?: (patch: Partial<Preferences>) => Promise<unknown>;
  readonly requestHub?: (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly checkMicrophonePermission?: () => Promise<boolean>;
  readonly requestMicrophonePermission?: () => Promise<boolean>;
  readonly onError?: (error: unknown) => void;
}

const EMPTY_SNAPSHOT: Snapshot = {
  states: [],
  areas: [],
  devices: [],
  entities: [],
  services: {},
  config: { location_name: 'My Home' },
  user: { name: 'Member', is_admin: true },
};

let currentBridgeState: MobileMediaBridgeState = {
  snapshot: null,
  preferences: defaults,
};
const listeners = new Set<() => void>();

export function publishMobileMediaSession(next: MobileMediaBridgeState): void {
  currentBridgeState = next;
  for (const listener of listeners) listener();
}

function subscribeBridge(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMobileMediaWorkspaceProps(): UniversalMediaWorkspaceProps {
  const bridge = useSyncExternalStore(
    subscribeBridge,
    () => currentBridgeState,
    () => currentBridgeState,
  );
  const latestBridge = useRef(bridge);
  latestBridge.current = bridge;

  const snapshot = bridge.snapshot ?? EMPTY_SNAPSHOT;
  const preferences = bridge.preferences;

  const [selectedDeviceIds, setSelectedDeviceIds] = useState<readonly string[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | undefined>();
  const [activeRouteId, setActiveRouteId] = useState<string | undefined>();
  const [protocolOverrides, setProtocolOverrides] = useState<Record<string, MediaProtocolId>>({});
  const [localVolumes, setLocalVolumes] = useState<
    Record<string, { value: number; expiresAt: number }>
  >({});
  const [activeIntercom, setActiveIntercom] = useState<ActiveIntercomUiSession | undefined>();
  const [micPermissionGranted, setMicPermissionGranted] = useState(false);
  const [authorizedNearbyIds, setAuthorizedNearbyIds] = useState<readonly string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const checker = bridge.checkMicrophonePermission ?? checkMobileMicrophonePermission;
    void checker()
      .then((granted) => {
        if (!cancelled) setMicPermissionGranted(granted);
      })
      .catch(() => {
        if (!cancelled) setMicPermissionGranted(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bridge.checkMicrophonePermission]);

  const projection = useMemo(
    () =>
      projectUniversalMediaFromSnapshot(snapshot, preferences, {
        protocolOverrides,
      }),
    [preferences, protocolOverrides, snapshot],
  );

  const mergedVolumes = useMemo(() => {
    const now = Date.now();
    const active: Record<string, number> = {};
    for (const [id, item] of Object.entries(localVolumes)) {
      if (item.expiresAt > now) active[id] = item.value;
    }
    return { ...projection.deviceVolumesPct, ...active };
  }, [localVolumes, projection.deviceVolumesPct]);

  const reportError = useCallback((err: unknown) => {
    latestBridge.current.onError?.(err);
  }, []);

  const callAction = useCallback(
    (action: HausAction) => {
      if (latestBridge.current.triggerActions) {
        void latestBridge.current.triggerActions([action]).catch(reportError);
      }
    },
    [reportError],
  );

  const savePatch = useCallback(
    (patch: Partial<Preferences>) => {
      if (latestBridge.current.patchPreferences) {
        void latestBridge.current.patchPreferences(patch).catch(reportError);
      }
    },
    [reportError],
  );

  const startHubRoute = useCallback(
    async (deviceIds: readonly string[], label: string, groupId?: string) => {
      if (!latestBridge.current.requestHub) return;
      if (activeRouteId && deviceIds.length === 0) {
        const stopId = activeRouteId;
        setActiveRouteId(undefined);
        await latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.routeStop(stopId), {})
          .catch(reportError);
        return;
      }
      if (deviceIds.length === 0) return;
      if (activeRouteId) {
        await latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.routeStop(activeRouteId), {})
          .catch(() => undefined);
      }
      try {
        const res = (await latestBridge.current.requestHub('POST', MEDIA_API_PATHS.routes, {
          sourceKind: 'home-device',
          sourceLabel: label,
          destinationDeviceIds: [...deviceIds],
          ...(groupId ? { groupId } : {}),
          controllerIsRemote: true,
        })) as { routeId?: string; executionStatus?: string } | undefined;
        if (res?.executionStatus === 'failed') {
          setSelectedDeviceIds([]);
          setActiveRouteId(undefined);
          return;
        }
        if (res?.routeId) setActiveRouteId(res.routeId);
      } catch (err) {
        setSelectedDeviceIds([]);
        setActiveRouteId(undefined);
        reportError(err);
      }
    },
    [activeRouteId, reportError],
  );

  const dispatchSession = useCallback(
    (
      sessionId: string,
      cmd: 'play-pause' | 'next' | 'previous' | 'stop' | 'volume' | 'mute' | 'seek',
      val?: number | boolean,
    ) => {
      const session = projection.nowPlayingSessions.find((s) => s.sessionId === sessionId);
      if (!session) return;
      const action = buildMediaSessionAction(snapshot, session, cmd, val);
      if (action) callAction(action);
    },
    [callAction, projection.nowPlayingSessions, snapshot],
  );

  const onSaveGroup = useCallback(
    (group: SavedMediaGroup) => {
      savePatch({
        mediaGroups: { ...preferences.mediaGroups, [group.id]: group },
      });
      setSelectedGroupId(group.id);
    },
    [preferences.mediaGroups, savePatch],
  );

  const onSaveReceiverConfig = useCallback(
    (config: HubMediaReceiverConfig) => {
      savePatch({
        mediaReceivers: { ...preferences.mediaReceivers, [config.hubId]: config },
      });
      if (latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.receiver, { ...config })
          .catch(reportError);
      }
    },
    [preferences.mediaReceivers, reportError, savePatch],
  );

  const onRenameHub = useCallback(
    (hubId: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      const cur = preferences.mediaReceivers?.[hubId] ?? projection.receiverConfig;
      savePatch({
        mediaReceivers: {
          ...preferences.mediaReceivers,
          [hubId]: { ...cur, hubId, friendlyName: trimmed },
        },
      });
      if (latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('PATCH', `/api/cluster/nodes/${encodeURIComponent(hubId)}`, {
            name: trimmed,
          })
          .catch(reportError);
      }
    },
    [preferences.mediaReceivers, projection.receiverConfig, reportError, savePatch],
  );

  const sendPttHeartbeat = useCallback(
    (pttPressed: boolean) => {
      const cur = activeIntercom;
      if (!cur) return;
      setActiveIntercom({
        ...cur,
        microphoneActive: pttPressed && micPermissionGranted && !cur.muted,
        state: pttPressed ? 'speaking' : 'ready',
      });
      if (latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.intercomHeartbeat(cur.callId), { pttPressed })
          .catch(reportError);
      }
    },
    [activeIntercom, micPermissionGranted, reportError],
  );

  useEffect(() => {
    if (!activeIntercom?.microphoneActive) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') sendPttHeartbeat(false);
    });
    return () => sub.remove();
  }, [activeIntercom?.microphoneActive, sendPttHeartbeat]);

  return {
    nowPlayingSessions: projection.nowPlayingSessions,
    devices: projection.devices,
    deviceProfiles: projection.deviceProfiles,
    savedGroups: projection.savedGroups,
    selectedDeviceIds,
    ...(selectedGroupId ? { selectedGroupId } : {}),
    deviceVolumesPct: mergedVolumes,
    authorizedNearbyIds,
    intercomEndpoints: projection.intercomEndpoints,
    ...(activeIntercom ? { activeIntercom } : {}),
    microphonePermissionGranted: micPermissionGranted,
    receiverConfig: projection.receiverConfig,
    rooms: snapshot.areas.map((a) => ({ id: a.area_id, name: a.name })),
    onToggleDevice: (id) => {
      setSelectedGroupId(undefined);
      const next = selectedDeviceIds.includes(id)
        ? selectedDeviceIds.filter((x) => x !== id)
        : [...selectedDeviceIds, id];
      setSelectedDeviceIds(next);
      const label =
        next.length === 1
          ? (projection.devices.find((d) => d.id === next[0])?.name ?? 'Haus Audio')
          : `${next.length} Speakers`;
      void startHubRoute(next, label);
    },
    onSelectGroup: (groupId) => {
      setSelectedGroupId(groupId);
      if (!groupId) {
        setSelectedDeviceIds([]);
        void startHubRoute([], 'Haus Audio');
        return;
      }
      const group = projection.savedGroups.find((g) => g.id === groupId);
      if (!group) return;
      const memberIds = group.members.map((m) => m.physicalDeviceId);
      setSelectedDeviceIds(memberIds);
      void startHubRoute(memberIds, group.name, group.id);
    },
    onPlayEverywhere: () => {
      const targets = projection.devices
        .filter((d) => d.supportsSpeaker && d.available && d.scope !== 'client-local')
        .map((d) => d.id);
      setSelectedGroupId(undefined);
      setSelectedDeviceIds(targets);
      void startHubRoute(targets, 'Everywhere');
    },
    onMasterVolume: (volumePct) => {
      const safe = Math.max(0, Math.min(100, Math.round(volumePct)));
      if (activeRouteId && latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.routeVolume(activeRouteId), { volumePct: safe })
          .catch(reportError);
      }
    },
    onMasterMute: (muted) => {
      if (activeRouteId && latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.routeMute(activeRouteId), { muted })
          .catch(reportError);
      }
    },
    onEmergencyStop: () => {
      setSelectedDeviceIds([]);
      setSelectedGroupId(undefined);
      setActiveRouteId(undefined);
      if (latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.emergencyStop, {})
          .catch(reportError);
      }
    },
    onDeviceVolume: (deviceId, volumePct) => {
      const safe = Number.isFinite(volumePct)
        ? Math.max(0, Math.min(100, Math.round(volumePct)))
        : SAFE_DEFAULT_STARTUP_VOLUME_PCT;
      const expiresAt = Date.now() + 2500;
      setLocalVolumes((prev) => ({ ...prev, [deviceId]: { value: safe, expiresAt } }));
      if (
        activeRouteId &&
        selectedDeviceIds.includes(deviceId) &&
        latestBridge.current.requestHub
      ) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.routeEndpointVolume(activeRouteId), {
            deviceId,
            volumePct: safe,
          })
          .catch(reportError);
        return;
      }
      const dev = projection.devices.find((d) => d.id === deviceId);
      if (!dev?.primaryEntityId) return;
      callAction({
        domain: 'media_player',
        service: 'volume_set',
        target: { entity_id: dev.primaryEntityId },
        service_data: { volume_level: Math.max(0, Math.min(1, safe / 100)) },
      });
    },
    onOverrideProtocol: (deviceId, proto) =>
      setProtocolOverrides((prev) => {
        const next = { ...prev };
        if (proto) next[deviceId] = proto;
        else delete next[deviceId];
        return next;
      }),
    onAuthorizeNearby: (deviceId) => {
      setAuthorizedNearbyIds((prev) => (prev.includes(deviceId) ? prev : [...prev, deviceId]));
      if (latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.nearbyAuthorize, { deviceId })
          .catch(reportError);
      }
    },
    onSessionPlayPause: (id) => dispatchSession(id, 'play-pause'),
    onSessionNext: (id) => dispatchSession(id, 'next'),
    onSessionPrevious: (id) => dispatchSession(id, 'previous'),
    onSessionSeek: (id, posSec) => dispatchSession(id, 'seek', posSec),
    onSessionVolume: (id, vol) => dispatchSession(id, 'volume', vol),
    onSessionMute: (id, muted) => dispatchSession(id, 'mute', muted),
    onSaveGroup,
    onSaveDeviceProfile: (profile: DeviceAudioProfile) => {
      savePatch({
        mediaDeviceProfiles: { ...preferences.mediaDeviceProfiles, [profile.deviceId]: profile },
      });
      void latestBridge.current
        .requestHub?.('POST', MEDIA_API_PATHS.deviceProfiles, { ...profile })
        .catch(reportError);
    },
    ...createMobileTestToneHandlers(projection.devices, () => latestBridge.current, reportError),
    onRequestMicPermission: () => {
      const requester =
        latestBridge.current.requestMicrophonePermission ?? requestMobileMicrophonePermission;
      void requester()
        .then((granted) => setMicPermissionGranted(granted))
        .catch((err) => {
          setMicPermissionGranted(false);
          reportError(err);
        });
    },
    onStartIntercom: (destinationIds: readonly string[], mode: IntercomMode) => {
      const start = async () => {
        if (!micPermissionGranted && mode !== 'announce') {
          const requester =
            latestBridge.current.requestMicrophonePermission ?? requestMobileMicrophonePermission;
          const granted = await requester().catch(() => false);
          setMicPermissionGranted(granted);
          if (!granted) {
            throw new Error(
              'Microphone permission is required for two-way or push-to-talk Intercom.',
            );
          }
        }
        if (!latestBridge.current.requestHub) {
          throw new Error('Connect to a Haus Hub to start Intercom.');
        }
        const created = (await latestBridge.current.requestHub(
          'POST',
          MEDIA_API_PATHS.intercomCalls,
          {
            destinationIds: [...destinationIds],
            mode,
            explicitMicrophoneConsent: mode !== 'announce' || micPermissionGranted,
          },
        )) as {
          callId?: string;
          state?: ActiveIntercomUiSession['state'];
          playbackDucked?: boolean;
        };
        if (!created?.callId) return;
        setActiveIntercom({
          callId: created.callId,
          destinationIds,
          mode,
          state: created.state ?? (mode === 'push-to-talk' ? 'ready' : 'speaking'),
          muted: false,
          microphoneActive: false,
          voiceLevel: 0,
          playbackDucked: Boolean(created.playbackDucked),
        });
      };
      void start().catch(reportError);
    },
    onEngagePushToTalk: () => sendPttHeartbeat(true),
    onReleasePushToTalk: () => sendPttHeartbeat(false),
    onToggleMuteIntercom: (muted) =>
      setActiveIntercom((cur) =>
        cur ? { ...cur, muted, microphoneActive: !muted && cur.microphoneActive } : cur,
      ),
    onEndIntercom: () => {
      const curId = activeIntercom?.callId;
      setActiveIntercom(undefined);
      if (curId && latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.intercomStop(curId), {})
          .catch(reportError);
      }
    },
    onEmergencyStopIntercom: () => {
      setActiveIntercom(undefined);
      if (latestBridge.current.requestHub) {
        void latestBridge.current
          .requestHub('POST', MEDIA_API_PATHS.intercomEmergencyStop, {})
          .catch(reportError);
      }
    },
    onSaveReceiverConfig,
    onRenameHub,
  };
}
