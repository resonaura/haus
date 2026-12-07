/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  MEDIA_API_PATHS,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  type DeviceAudioProfile,
  type HubMediaReceiverConfig,
  type MediaProtocolId,
  type PhysicalMediaDevice,
  type PlaybackModeId,
  type UnifiedNowPlayingSession,
} from '@haus/core/media';
import type { Preferences } from '@haus/core/preferences';
import { buildMediaSessionAction } from '@haus/ha/media';
import type { HausAction, Snapshot } from '@haus/ha/types';
import type { ActiveIntercomUiSession } from '@haus/ui/components';
import { clampVolumePct, hubRouteSessionId } from './helpers';

export type HubMediaRequester = (
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;

export interface RouteStartCallbacks {
  readonly requestHub?: HubMediaRequester;
  readonly isSystemAudioDefault: () => boolean;
  readonly getActiveRouteId: () => string | undefined;
  readonly setActiveRouteId: (routeId: string | undefined) => void;
  readonly setActiveRouteLabel: (label: string | undefined) => void;
  readonly setActiveRouteVolumePct: (pct: number) => void;
  readonly setActiveRouteMuted: (muted: boolean) => void;
  readonly clearSelection: () => void;
  readonly setRouteError: (msg: string | undefined) => void;
  readonly onActiveRouteChange?: (routeId: string | undefined) => void;
  readonly onAirPlayPairingRequired?: (
    detail: string,
    sinkErrors?: Readonly<Record<string, string>>,
  ) => boolean;
  readonly reportError: (err: unknown) => void;
  readonly isLatestOp: (opSeq: number) => boolean;
}

export async function executeStartHubRoute(
  input: {
    readonly opSeq: number;
    readonly deviceIds: readonly string[];
    readonly label: string;
    readonly groupId?: string;
    readonly sourceKind: 'home-device' | 'client-system-audio';
    readonly playbackMode?: PlaybackModeId;
  },
  cb: RouteStartCallbacks,
): Promise<void> {
  const previousRouteId = cb.getActiveRouteId();
  if (input.deviceIds.length === 0) {
    cb.setActiveRouteId(undefined);
    cb.setActiveRouteLabel(undefined);
    cb.setRouteError(undefined);
    cb.onActiveRouteChange?.(undefined);
    if (previousRouteId && cb.requestHub) {
      await cb
        .requestHub('POST', MEDIA_API_PATHS.routeStop(previousRouteId), {})
        .catch(() => undefined);
    }
    return;
  }
  if (!cb.requestHub) return;
  if (previousRouteId) {
    await cb
      .requestHub('POST', MEDIA_API_PATHS.routeStop(previousRouteId), {})
      .catch(() => undefined);
    if (!cb.isLatestOp(input.opSeq)) return;
  }

  const resolvedSourceKind = cb.isSystemAudioDefault() ? 'client-system-audio' : input.sourceKind;
  cb.setRouteError(undefined);
  try {
    const res = (await cb.requestHub('POST', MEDIA_API_PATHS.routes, {
      sourceKind: resolvedSourceKind,
      sourceLabel: input.label,
      destinationDeviceIds: [...input.deviceIds],
      ...(input.groupId ? { groupId: input.groupId } : {}),
    })) as
      | {
          routeId?: string;
          executionStatus?: string;
          sinkErrors?: Record<string, string>;
          volumePct?: number;
          masterVolumePct?: number;
          muted?: boolean;
        }
      | undefined;

    if (!cb.isLatestOp(input.opSeq)) {
      if (res?.routeId) {
        void cb
          .requestHub('POST', MEDIA_API_PATHS.routeStop(res.routeId), {})
          .catch(() => undefined);
      }
      return;
    }
    if (res?.executionStatus === 'failed') {
      const detail =
        Object.values(res.sinkErrors ?? {})[0] ?? 'All target speakers failed to connect.';
      cb.clearSelection();
      cb.setActiveRouteId(undefined);
      cb.setActiveRouteLabel(undefined);
      cb.onActiveRouteChange?.(undefined);
      if (cb.onAirPlayPairingRequired?.(detail, res.sinkErrors)) return;
      cb.setRouteError(detail);
      cb.reportError(new Error(detail));
      return;
    }
    if (res?.routeId) {
      const resolvedVol = res.volumePct ?? res.masterVolumePct;
      cb.setActiveRouteId(res.routeId);
      cb.setActiveRouteLabel(input.label);
      cb.setActiveRouteVolumePct(
        typeof resolvedVol === 'number'
          ? clampVolumePct(resolvedVol)
          : SAFE_DEFAULT_STARTUP_VOLUME_PCT,
      );
      cb.setActiveRouteMuted(Boolean(res.muted));
      cb.onActiveRouteChange?.(res.routeId);
    }
  } catch (err) {
    if (!cb.isLatestOp(input.opSeq)) return;
    const msg = err instanceof Error ? err.message : 'Playback route could not start.';
    cb.clearSelection();
    cb.setActiveRouteId(undefined);
    cb.setActiveRouteLabel(undefined);
    cb.onActiveRouteChange?.(undefined);
    if (cb.onAirPlayPairingRequired?.(msg)) return;
    cb.setRouteError(msg);
    cb.reportError(err);
  }
}

export function dispatchUnifiedSessionCommand(input: {
  readonly sessionId: string;
  readonly command: 'play-pause' | 'next' | 'previous' | 'stop' | 'volume' | 'mute' | 'seek';
  readonly val?: number | boolean;
  readonly activeRouteId?: string;
  readonly sessions: readonly UnifiedNowPlayingSession[];
  readonly snapshot: Pick<Snapshot, 'states' | 'areas' | 'devices' | 'entities' | 'config'>;
  readonly call: (action: HausAction) => Promise<unknown>;
  readonly onMasterVolume: (vol: number) => void;
  readonly onMasterMute: (muted: boolean) => void;
  readonly onStopActiveRoute: () => void;
  readonly reportError: (err: unknown) => void;
}): void {
  if (input.activeRouteId && input.sessionId === hubRouteSessionId(input.activeRouteId)) {
    if (input.command === 'volume' && typeof input.val === 'number') {
      input.onMasterVolume(input.val);
    } else if (input.command === 'mute' && typeof input.val === 'boolean') {
      input.onMasterMute(input.val);
    } else if (input.command === 'stop') {
      input.onStopActiveRoute();
    }
    return;
  }
  const session = input.sessions.find((s) => s.sessionId === input.sessionId);
  if (!session) return;
  const action = buildMediaSessionAction(input.snapshot, session, input.command, input.val);
  if (action) {
    input.call(action).catch(input.reportError);
  }
}

export function resolveDeviceProtocolHint(
  devices: ReadonlyArray<{ readonly id: string; readonly preferredProtocol?: MediaProtocolId }>,
  selectedIds: readonly string[],
): MediaProtocolId | undefined {
  return devices.find((d) => selectedIds.includes(d.id))?.preferredProtocol;
}

export function applyDeviceVolumeControl(input: {
  readonly deviceId: string;
  readonly volumePct: number;
  readonly activeRouteId?: string;
  readonly selectedDeviceIds: readonly string[];
  readonly devices: readonly PhysicalMediaDevice[];
  readonly snapshot: Pick<Snapshot, 'states'>;
  readonly setLocalVolume: (deviceId: string, volumePct: number) => void;
  readonly requestHub?: HubMediaRequester;
  readonly call: (action: HausAction) => Promise<unknown>;
  readonly reportError: (err: unknown) => void;
}): void {
  const safePct = clampVolumePct(input.volumePct);
  input.setLocalVolume(input.deviceId, safePct);
  if (input.activeRouteId && input.selectedDeviceIds.includes(input.deviceId) && input.requestHub) {
    void input
      .requestHub('POST', MEDIA_API_PATHS.routeEndpointVolume(input.activeRouteId), {
        deviceId: input.deviceId,
        volumePct: safePct,
      })
      .catch(input.reportError);
    return;
  }
  const dev = input.devices.find((d) => d.id === input.deviceId);
  if (!dev?.primaryEntityId) return;
  const entity = input.snapshot.states.find((s) => s.entity_id === dev.primaryEntityId);
  if (!entity) return;
  input
    .call({
      domain: 'media_player',
      service: 'volume_set',
      target: { entity_id: entity.entity_id },
      service_data: { volume_level: Math.max(0, Math.min(1, safePct / 100)) },
    })
    .catch(input.reportError);
}

export function saveAndSyncReceiverConfig(input: {
  readonly config: HubMediaReceiverConfig;
  readonly preferences: Pick<Preferences, 'mediaReceivers'>;
  readonly savePreferences: (patch: Partial<Preferences>) => void;
  readonly requestHub?: HubMediaRequester;
  readonly reportError: (err: unknown) => void;
}): void {
  input.savePreferences({
    mediaReceivers: { ...input.preferences.mediaReceivers, [input.config.hubId]: input.config },
  });
  if (input.requestHub) {
    void input
      .requestHub('POST', MEDIA_API_PATHS.receiver, { ...input.config })
      .catch(input.reportError);
  }
}

export function saveAndSyncDeviceProfile(input: {
  readonly profile: DeviceAudioProfile;
  readonly preferences: Pick<Preferences, 'mediaDeviceProfiles'>;
  readonly savePreferences: (patch: Partial<Preferences>) => void;
  readonly requestHub?: HubMediaRequester;
  readonly reportError: (err: unknown) => void;
}): void {
  input.savePreferences({
    mediaDeviceProfiles: {
      ...input.preferences.mediaDeviceProfiles,
      [input.profile.deviceId]: input.profile,
    },
  });
  if (input.requestHub) {
    void input
      .requestHub('POST', MEDIA_API_PATHS.deviceProfiles, { ...input.profile })
      .catch(input.reportError);
  }
}

export function formatRouteDisplayLabel(
  devices: ReadonlyArray<{ readonly id: string; readonly name: string }>,
  ids: readonly string[],
): string {
  return ids.length === 1
    ? (devices.find((d) => d.id === ids[0])?.name ?? 'Haus Audio')
    : `${ids.length} Speakers`;
}

export function buildSystemDriverWorkspaceProps(input: {
  readonly systemDriverStatus?: import('@haus/ui/components').SystemDriverUiStatus;
  readonly firstTimeHausAudioPrompt?: boolean;
  readonly onInstallSystemDriver?: () => Promise<void>;
  readonly onSelectSystemAudioAsDefault?: () => Promise<void>;
  readonly restorePreviousOsOutput?: () => Promise<void>;
  readonly reportError: (err: unknown) => void;
}) {
  return {
    ...(input.systemDriverStatus ? { systemDriverStatus: input.systemDriverStatus } : {}),
    ...(input.firstTimeHausAudioPrompt ? { firstTimeHausAudioPrompt: true } : {}),
    ...(input.onInstallSystemDriver
      ? {
          onInstallSystemDriver: () =>
            void input.onInstallSystemDriver?.().catch(input.reportError),
        }
      : {}),
    ...(input.onSelectSystemAudioAsDefault
      ? {
          onSelectSystemAudioAsDefault: () =>
            void input.onSelectSystemAudioAsDefault?.().catch(input.reportError),
        }
      : {}),
    ...(input.restorePreviousOsOutput
      ? {
          canRestorePreviousOsOutput: true,
          onRestorePreviousOsOutput: () =>
            void input.restorePreviousOsOutput?.().catch(input.reportError),
        }
      : {}),
  };
}

export function renameMediaHubNode(input: {
  readonly hubId: string;
  readonly newName: string;
  readonly fallbackConfig: HubMediaReceiverConfig;
  readonly preferences: Pick<Preferences, 'mediaReceivers'>;
  readonly savePreferences: (patch: Partial<Preferences>) => void;
  readonly requestHub?: HubMediaRequester;
  readonly reportError: (err: unknown) => void;
}): void {
  const trimmed = input.newName.trim();
  if (!trimmed) return;
  const existing = input.preferences.mediaReceivers ?? {};
  const currentCfg = existing[input.hubId] ?? input.fallbackConfig;
  input.savePreferences({
    mediaReceivers: {
      ...existing,
      [input.hubId]: { ...currentCfg, hubId: input.hubId, friendlyName: trimmed },
    },
  });
  if (input.requestHub) {
    void input
      .requestHub('PATCH', `/api/cluster/nodes/${encodeURIComponent(input.hubId)}`, {
        name: trimmed,
      })
      .catch(input.reportError);
  }
}

export function emitIntercomPttHeartbeat(input: {
  readonly current?: ActiveIntercomUiSession;
  readonly pttPressed: boolean;
  readonly micPermissionGranted: boolean;
  readonly setActiveIntercom: (next: ActiveIntercomUiSession) => void;
  readonly requestHub?: HubMediaRequester;
  readonly reportError: (err: unknown) => void;
}): void {
  const cur = input.current;
  if (!cur) return;
  input.setActiveIntercom({
    ...cur,
    microphoneActive: input.pttPressed && input.micPermissionGranted && !cur.muted,
    state: input.pttPressed ? 'speaking' : 'ready',
  });
  if (input.requestHub) {
    void input
      .requestHub('POST', MEDIA_API_PATHS.intercomHeartbeat(cur.callId), {
        pttPressed: input.pttPressed,
      })
      .catch(input.reportError);
  }
}

export function requestMicrophoneAccess(input: {
  readonly requestMicrophonePermission?: () => Promise<boolean>;
  readonly setMicPermissionGranted: (granted: boolean) => void;
  readonly reportError: (err: unknown) => void;
}): void {
  if (!input.requestMicrophonePermission) {
    input.setMicPermissionGranted(false);
    return;
  }
  void input
    .requestMicrophonePermission()
    .then((granted) => input.setMicPermissionGranted(granted))
    .catch((err) => {
      input.setMicPermissionGranted(false);
      input.reportError(err);
    });
}

export function dispatchStopIntercom(input: {
  readonly callId?: string;
  readonly emergency?: boolean;
  readonly setActiveIntercom: (next: undefined) => void;
  readonly requestHub?: HubMediaRequester;
  readonly reportError: (err: unknown) => void;
}): void {
  input.setActiveIntercom(undefined);
  if (!input.requestHub) return;
  const path = input.emergency
    ? MEDIA_API_PATHS.intercomEmergencyStop
    : input.callId
      ? MEDIA_API_PATHS.intercomStop(input.callId)
      : undefined;
  if (path) void input.requestHub('POST', path, {}).catch(input.reportError);
}

function isHaTestToneFallback(value: unknown): value is {
  readonly deliveredVia: 'ha-media-player-fallback';
  readonly haEntityId: string;
  readonly chimeUrl: string;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'deliveredVia' in value &&
    value.deliveredVia === 'ha-media-player-fallback' &&
    'haEntityId' in value &&
    typeof value.haEntityId === 'string' &&
    value.haEntityId.length > 0 &&
    'chimeUrl' in value &&
    typeof value.chimeUrl === 'string' &&
    value.chimeUrl.length > 0
  );
}

/**
 * Triggers a soft, bounded test chime on ANY speaker — even unselected or standalone.
 * Primary path goes through Hub (`POST /api/media/test-tone`, which transiently connects
 * and cleanly closes the speaker session). When the speaker is an HA `media_player.*`
 * entity without a direct Hub LAN endpoint yet, falls back to `media_player.play_media`
 * using the Hub's synthesized soft chime WAV URL.
 */
export async function dispatchSafeSpeakerTestTone(input: {
  readonly targetDeviceId: string;
  readonly role: string;
  readonly devices: readonly PhysicalMediaDevice[];
  readonly requestHub?: HubMediaRequester;
  readonly call: (action: HausAction) => Promise<unknown>;
  readonly onAirPlayPairingRequired?: (detail: string) => boolean;
  readonly reportError: (err: unknown) => void;
}): Promise<void> {
  const dev = input.devices.find((d) => d.id === input.targetDeviceId);
  const entityId = dev?.entityIds[0];
  const haDeviceId = dev?.haDeviceId;
  const audioSinkSelector = dev?.endpoints.find(
    (e) => e.protocol === 'physical',
  )?.audioSinkSelector;
  const resolvedTargetId =
    !input.targetDeviceId.startsWith('physical:') &&
    dev?.preferredProtocol === 'physical' &&
    audioSinkSelector
      ? `physical:${audioSinkSelector}`
      : input.targetDeviceId;
  if (!input.requestHub) return;
  try {
    const res = await input.requestHub('POST', MEDIA_API_PATHS.testTone, {
      targetDeviceId: resolvedTargetId,
      ...(entityId ? { entityId } : {}),
      ...(haDeviceId ? { haDeviceId } : {}),
      ...(audioSinkSelector ? { audioSinkSelector } : {}),
      role: input.role,
      levelDbfs: -24,
    });
    if (isHaTestToneFallback(res)) {
      await input.call({
        domain: 'media_player',
        service: 'play_media',
        target: { entity_id: res.haEntityId },
        service_data: {
          media_content_id: res.chimeUrl,
          media_content_type: 'music',
          announce: true,
        },
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (input.onAirPlayPairingRequired?.(msg)) return;
    input.reportError(err);
  }
}

export function buildMediaConfigHandlers(input: {
  readonly getRuntime: () => {
    readonly preferences: Pick<Preferences, 'mediaDeviceProfiles' | 'mediaReceivers'>;
    readonly savePreferences: (patch: Partial<Preferences>) => void;
    readonly requestHub?: HubMediaRequester;
  };
  readonly fallbackConfig: HubMediaReceiverConfig;
  readonly reportError: (err: unknown) => void;
}): {
  readonly onSaveDeviceProfile: (profile: DeviceAudioProfile) => void;
  readonly onSaveReceiverConfig: (config: HubMediaReceiverConfig) => void;
  readonly onRenameHub: (hubId: string, newName: string) => void;
} {
  return {
    onSaveDeviceProfile: (profile) =>
      saveAndSyncDeviceProfile({ profile, ...input.getRuntime(), reportError: input.reportError }),
    onSaveReceiverConfig: (config) =>
      saveAndSyncReceiverConfig({ config, ...input.getRuntime(), reportError: input.reportError }),
    onRenameHub: (hubId, newName) =>
      renameMediaHubNode({
        hubId,
        newName,
        fallbackConfig: input.fallbackConfig,
        ...input.getRuntime(),
        reportError: input.reportError,
      }),
  };
}
