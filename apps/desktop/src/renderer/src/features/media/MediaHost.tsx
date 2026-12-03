/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CameraTalkbackDestinationConfig } from '@haus/core/media';
import type { Preferences } from '@haus/core/preferences';
import {
  projectUniversalMediaFromSnapshot,
  resolveCameraTalkbackDestination,
} from '@haus/ha/media';
import type { Snapshot } from '@haus/ha/types';
import {
  ingestHubMediaMetersStateChanges,
  NowPlayingPillBar,
  UiIcon,
  UniversalMediaWorkspace,
  type SystemDriverUiStatus,
} from '@haus/ui/components';
import { HausButton, Row, Stack, Text } from '@haus/ui/primitives';
import { colorToken, corners, insets, pct, SolidMaterial } from '@haus/ui/ir';
import { useUniversalMediaController } from '../../../../shared/media/controller';
import type { Route } from '../../app/navigation';
import type { useHaus } from '../../hooks/useHaus';
import { serverRequest } from '../servers/server-api';

type Haus = ReturnType<typeof useHaus>;

interface ElectronMediaStoreState {
  readonly snapshot?: Snapshot;
  readonly preferences?: Preferences;
  readonly savePreferences?: (patch: Partial<Preferences>) => void;
}

let currentMediaStoreState: ElectronMediaStoreState = {};
const mediaStoreListeners = new Set<() => void>();

function subscribeMediaStore(listener: () => void): () => void {
  mediaStoreListeners.add(listener);
  return () => mediaStoreListeners.delete(listener);
}

function setMediaStoreState(next: ElectronMediaStoreState): void {
  currentMediaStoreState = next;
  for (const listener of mediaStoreListeners) listener();
}

export function useElectronCameraTalkback(cameraEntityId: string): {
  readonly destination?: CameraTalkbackDestinationConfig;
  readonly hubOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly speakerOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly onChange?: (next: CameraTalkbackDestinationConfig) => void;
} {
  const store = useSyncExternalStore(
    subscribeMediaStore,
    () => currentMediaStoreState,
    () => currentMediaStoreState,
  );
  if (!store.snapshot || !store.preferences || !store.savePreferences) {
    return {};
  }
  const projection = projectUniversalMediaFromSnapshot(store.snapshot, store.preferences);
  const destination = resolveCameraTalkbackDestination(cameraEntityId, store.preferences);
  const save = store.savePreferences;
  const prefs = store.preferences;
  return {
    destination,
    hubOptions: projection.talkbackHubOptions,
    speakerOptions: projection.talkbackSpeakerOptions,
    onChange: (next) =>
      save({
        cameraTalkbackTargets: {
          ...prefs.cameraTalkbackTargets,
          [cameraEntityId]: next,
        },
      }),
  };
}

function useElectronMediaController(haus: Haus) {
  const [driverStatus, setDriverStatus] = useState<SystemDriverUiStatus | undefined>();
  const [firstTimePrompt, setFirstTimePrompt] = useState(false);
  const [activeRouteId, setActiveRouteId] = useState<string | undefined>();

  useEffect(() => {
    setMediaStoreState({
      snapshot: haus.snapshot,
      preferences: haus.preferences,
      savePreferences: haus.savePreferences,
    });
  }, [haus.preferences, haus.savePreferences, haus.snapshot]);

  useEffect(() => {
    let cancelled = false;
    void window.hausNative
      ?.systemAudioStatus?.()
      .then((snap) => {
        if (!cancelled) setDriverStatus(snap);
      })
      .catch(() => undefined);
    const unsub = window.hausNative?.onEvent((ev) => {
      if (ev.type === 'system-audio-default-changed') {
        setDriverStatus(ev.status);
        setFirstTimePrompt(ev.status.isDefaultOutput);
      } else if (ev.type === 'helper-live' && ev.topic === 'media-meters') {
        ingestHubMediaMetersStateChanges(ev.stateChanges);
      }
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  const isLiveHub = haus.mode === 'live' && haus.status === 'connected';

  useEffect(() => {
    const next = isLiveHub && driverStatus?.isDefaultOutput ? activeRouteId : undefined;
    void window.hausNative?.systemAudioSetActiveRoute?.(next).catch(() => undefined);
    return () => {
      if (next) {
        void window.hausNative?.systemAudioSetActiveRoute?.(undefined).catch(() => undefined);
      }
    };
  }, [activeRouteId, driverStatus?.isDefaultOutput, isLiveHub]);

  const checkMicrophonePermission = async (): Promise<boolean> => {
    try {
      const perms = navigator.permissions;
      if (!perms?.query) return false;
      const status = await perms.query({ name: 'microphone' as PermissionName });
      return status.state === 'granted';
    } catch {
      return false;
    }
  };

  const requestMicrophonePermission = async (): Promise<boolean> => {
    try {
      const stream = await navigator.mediaDevices?.getUserMedia({ audio: true });
      if (!stream) return false;
      for (const track of stream.getTracks()) track.stop();
      return true;
    } catch {
      return false;
    }
  };

  return useUniversalMediaController({
    snapshot: haus.snapshot,
    preferences: haus.preferences,
    call: (action) => haus.act(action),
    savePreferences: (patch) => haus.savePreferences(patch),
    checkMicrophonePermission,
    requestMicrophonePermission,
    systemDriverStatus: driverStatus,
    firstTimeHausAudioPrompt: firstTimePrompt,
    onActiveRouteChange: setActiveRouteId,
    onInstallSystemDriver: async () => {
      const next = await window.hausNative?.systemAudioInstall?.(true);
      if (next) setDriverStatus(next);
    },
    onSelectSystemAudioAsDefault: async () => {
      const next = await window.hausNative?.systemAudioSelectDefault?.();
      if (next) {
        setDriverStatus(next);
        setFirstTimePrompt(next.isDefaultOutput);
      }
    },
    restorePreviousOsOutput: async () => {
      await window.hausNative?.systemAudioRestoreDefault?.();
      const next = await window.hausNative?.systemAudioStatus?.();
      if (next) setDriverStatus(next);
      setFirstTimePrompt(false);
    },
    ...(isLiveHub
      ? {
          requestHub: (
            method: 'GET' | 'POST' | 'PATCH',
            path: string,
            body?: Record<string, unknown>,
          ) => serverRequest(method, path, body),
        }
      : {}),
    onError: (err) =>
      haus.notify(err instanceof Error ? err.message : 'Media action could not complete.'),
  });
}

export function MediaHost({ route, haus }: { readonly route: Route; readonly haus: Haus }) {
  const { workspaceProps } = useElectronMediaController(haus);
  return route.kind === 'audio' ? <UniversalMediaWorkspace {...workspaceProps} /> : null;
}

export function MediaCategoryBanner({
  haus,
  onOpenStudio,
}: {
  readonly haus: Haus;
  readonly onOpenStudio: () => void;
}) {
  const { projection, workspaceProps } = useElectronMediaController(haus);
  const lead = projection.nowPlayingSessions[0];

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100), margin: insets(0, 0, 18, 0) } }}>
      {lead && (
        <NowPlayingPillBar
          session={lead}
          onExpand={onOpenStudio}
          onPlayPause={() => workspaceProps.onSessionPlayPause?.(lead.sessionId)}
          onOpenPicker={onOpenStudio}
        />
      )}
      <Row
        justify="between"
        align="center"
        gapPx={12}
        style={{
          layout: { width: pct(100), padding: insets(12, 16) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Stack gapPx={2}>
          <Text size={13} weight={600}>
            Universal Audio, Surround Studio & Intercom
          </Text>
          <Text size={11.5} tone="muted">
            Group any speakers, configure 5.1–7.1.4 spatial stages, manage Hub receivers, or talk to
            any room.
          </Text>
        </Stack>
        <HausButton
          id="open-electron-audio-studio"
          size="sm"
          variant="secondary"
          onPress={onOpenStudio}
        >
          <Row align="center" gapPx={6}>
            <UiIcon name="speaker" size={14} />
            <Text size={12}>Open Studio</Text>
          </Row>
        </HausButton>
      </Row>
    </Stack>
  );
}
