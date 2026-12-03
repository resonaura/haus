/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  MEDIA_API_PATHS,
  SAFE_DEFAULT_STARTUP_VOLUME_PCT,
  type IntercomMode,
  type MediaProtocolId,
  type UnifiedNowPlayingSession,
} from '@haus/core/media';
import type { ActiveIntercomUiSession } from '@haus/ui/components';

export function hubRouteSessionId(routeId: string): string {
  return `hub-route:${routeId}`;
}

export function clampVolumePct(pct: number): number {
  if (!Number.isFinite(pct)) return SAFE_DEFAULT_STARTUP_VOLUME_PCT;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function mergeNowPlayingSessionsWithHubRoute(input: {
  readonly projectionSessions: readonly UnifiedNowPlayingSession[];
  readonly activeRouteId?: string;
  readonly activeRouteLabel?: string;
  readonly activeRouteVolumePct: number;
  readonly activeRouteMuted: boolean;
  readonly destinationDeviceIds: readonly string[];
  readonly primaryProtocol?: MediaProtocolId;
  readonly nowMs?: number;
}): readonly UnifiedNowPlayingSession[] {
  if (!input.activeRouteId || input.destinationDeviceIds.length === 0) {
    return input.projectionSessions;
  }
  const routeSession: UnifiedNowPlayingSession = {
    sessionId: hubRouteSessionId(input.activeRouteId),
    authoritativeSource: 'haus-session',
    state: 'playing',
    mediaType: 'system-audio',
    title: input.activeRouteLabel || 'Haus System Audio',
    artist: `${input.destinationDeviceIds.length} speaker${input.destinationDeviceIds.length === 1 ? '' : 's'}`,
    destinationDeviceIds: input.destinationDeviceIds,
    destinationNames: [input.activeRouteLabel || 'Haus System Audio'],
    activeProtocol: input.primaryProtocol ?? 'haus-native',
    volumePct: input.activeRouteVolumePct,
    muted: input.activeRouteMuted,
    positionUpdatedAtMs: input.nowMs ?? Date.now(),
    routeHealth: 'healthy',
    supportedControls: {
      playPause: false,
      next: false,
      previous: false,
      stop: true,
      seek: false,
      volume: true,
      mute: true,
      selectSource: false,
      group: true,
    },
  };
  return [
    routeSession,
    ...input.projectionSessions.filter((s) => s.sessionId !== routeSession.sessionId),
  ];
}

export function recordExpiringLocalVolume(
  setLocalVolumes: (
    updater: (
      prev: Record<string, { value: number; expiresAt: number }>,
    ) => Record<string, { value: number; expiresAt: number }>,
  ) => void,
  deviceId: string,
  value: number,
  ttlMs = 2500,
): void {
  const expiresAt = Date.now() + ttlMs;
  setLocalVolumes((prev) => ({ ...prev, [deviceId]: { value, expiresAt } }));
  const t = setTimeout(() => {
    setLocalVolumes((prev) => {
      const cur = prev[deviceId];
      if (!cur || cur.expiresAt > Date.now()) return prev;
      const next = { ...prev };
      delete next[deviceId];
      return next;
    });
  }, ttlMs + 100);
  if (typeof (t as { unref?: () => void }).unref === 'function')
    (t as { unref: () => void }).unref();
}

export function attachPttWindowSafetyRelease(release: () => void): () => void {
  if (typeof globalThis.addEventListener !== 'function') return () => undefined;
  globalThis.addEventListener('blur', release);
  globalThis.addEventListener('pagehide', release);
  globalThis.addEventListener('offline', release);
  return () => {
    globalThis.removeEventListener('blur', release);
    globalThis.removeEventListener('pagehide', release);
    globalThis.removeEventListener('offline', release);
  };
}

export function filterActiveLocalVolumes(
  projectionVolumes: Readonly<Record<string, number>>,
  localVolumes: Readonly<Record<string, { value: number; expiresAt: number }>>,
): Readonly<Record<string, number>> {
  const now = Date.now();
  const activeOverrides: Record<string, number> = {};
  for (const [id, entry] of Object.entries(localVolumes)) {
    if (entry.expiresAt > now) {
      activeOverrides[id] = entry.value;
    }
  }
  return { ...projectionVolumes, ...activeOverrides };
}

export async function handleHubMediaManagement(
  method: unknown,
  path: string,
  data: unknown,
  api: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>,
): Promise<unknown> {
  return api(`/api/${path}`, {
    method: typeof method === 'string' ? method.toUpperCase() : 'GET',
    ...(data !== undefined ? { body: data } : {}),
  });
}

export async function invokeStartIntercomSession(input: {
  readonly destinationIds: readonly string[];
  readonly mode: IntercomMode;
  readonly micPermissionGranted: boolean;
  readonly requestMicrophonePermission?: () => Promise<boolean>;
  readonly requestHub?: (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Record<string, unknown>,
  ) => Promise<unknown>;
  readonly setMicPermissionGranted: (granted: boolean) => void;
  readonly setActiveIntercom: (session: ActiveIntercomUiSession) => void;
}): Promise<void> {
  const requiresMic = input.mode !== 'announce' || input.micPermissionGranted;
  if (!input.micPermissionGranted && input.mode !== 'announce') {
    const granted = input.requestMicrophonePermission
      ? await input.requestMicrophonePermission().catch(() => false)
      : false;
    input.setMicPermissionGranted(granted);
    if (!granted) {
      throw new Error('Microphone permission is required for two-way or push-to-talk Intercom.');
    }
  }
  if (!input.requestHub) {
    throw new Error('Connect to a Haus Hub to start an Intercom session.');
  }
  const created = (await input.requestHub('POST', MEDIA_API_PATHS.intercomCalls, {
    destinationIds: [...input.destinationIds],
    mode: input.mode,
    explicitMicrophoneConsent: requiresMic,
  })) as { callId?: string; state?: ActiveIntercomUiSession['state']; playbackDucked?: boolean };

  if (!created?.callId) return;
  input.setActiveIntercom({
    callId: created.callId,
    destinationIds: input.destinationIds,
    mode: input.mode,
    state: created.state ?? (input.mode === 'push-to-talk' ? 'ready' : 'speaking'),
    muted: false,
    microphoneActive: false,
    voiceLevel: 0,
    playbackDucked: Boolean(created.playbackDucked),
  });
}
