/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toMediaManagementPath } from '@haus/core/media';
import type { ManagementPort } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import type { Preferences } from '@haus/ha/view/preferences';
import { buildAction } from '@haus/ha/view/controls/action';
import {
  NowPlayingPillBar,
  UiIcon,
  UniversalMediaWorkspace,
  type MediaWorkspaceTab,
  type SystemDriverUiStatus,
} from '@haus/ui/components';
import { colorToken, corners, insets, pct, SolidMaterial } from '@haus/ui/ir';
import { HausButton, Row, Stack, Text } from '@haus/ui/primitives';
import { useUniversalMediaController } from '../../shared/media/controller.js';
import type { DeviceControl } from '../home/cards.js';
import type { HomeRoute } from '../shell.js';
import { hasNativeSystemAudio } from '../../shared/media/port.js';
import { createGpuiSystemAudioLifecycle, startGpuiSystemAudioCoordinator } from './system-audio.js';

export interface GpuiMediaProps {
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly management?: ManagementPort;
  readonly initialTab?: MediaWorkspaceTab;
  readonly onControl: DeviceControl;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onGo?: (route: HomeRoute) => void;
}

function useGpuiMediaBridge({
  snapshot,
  preferences,
  management,
  onControl,
  onPreferencesPatch,
}: GpuiMediaProps) {
  const call = useCallback(
    async (action: {
      domain: string;
      service: string;
      target: { entity_id: string };
      service_data?: Record<string, unknown>;
    }) => {
      const entityId = action.target.entity_id;
      const entity = snapshot.states.find((s) => s.entity_id === entityId);
      if (!entity) return;
      if (action.service === 'media_play_pause') onControl(entityId, 'play-pause');
      else if (action.service === 'media_next_track') onControl(entityId, 'media-next');
      else if (action.service === 'media_previous_track') onControl(entityId, 'media-previous');
      else if (action.service === 'media_stop') onControl(entityId, 'media-stop');
      else if (
        action.service === 'volume_set' &&
        typeof action.service_data?.volume_level === 'number'
      ) {
        onControl(entityId, 'volume', Math.round(action.service_data.volume_level * 100));
      } else if (
        action.service === 'volume_mute' &&
        typeof action.service_data?.is_volume_muted === 'boolean'
      ) {
        onControl(entityId, 'media-mute', action.service_data.is_volume_muted);
      } else if (
        action.service === 'media_seek' &&
        typeof action.service_data?.seek_position === 'number'
      ) {
        const built = buildAction(entity, 'media-seek', action.service_data.seek_position);
        if (built) onControl(entityId, 'media-seek', action.service_data.seek_position);
      } else if (management && hasNativeSystemAudio(management) && management.callService) {
        await management.callService(action);
      }
    },
    [management, onControl, snapshot.states],
  );

  const requestHub = useCallback(
    async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: Record<string, unknown>) => {
      if (!management) return undefined;
      return management.management({
        method,
        path: toMediaManagementPath(path),
        ...(body !== undefined ? { data: body } : {}),
      });
    },
    [management],
  );

  const lifecycle = useMemo(() => createGpuiSystemAudioLifecycle(), []);
  const [driverStatus, setDriverStatus] = useState<SystemDriverUiStatus | undefined>();
  const [ownsSystemAudioPicker, setOwnsSystemAudioPicker] = useState(false);
  const [activeRouteId, setActiveRouteId] = useState<string | undefined>();

  useEffect(() => {
    let cancelled = false;
    let disposeCoord: (() => Promise<void>) | undefined;
    void startGpuiSystemAudioCoordinator(lifecycle, (snap) => {
      if (cancelled) return;
      setDriverStatus((cur) => {
        if (cur?.state === 'installing') return cur;
        if (
          cur?.lastError &&
          cur.coreAudioPresent === snap.coreAudioPresent &&
          cur.isDefaultOutput === snap.isDefaultOutput
        ) {
          return cur;
        }
        return snap.isDefaultOutput && cur?.capture ? { ...snap, capture: cur.capture } : snap;
      });
    })
      .then((coord) => {
        if (cancelled) {
          void coord.dispose();
          return;
        }
        disposeCoord = coord.dispose;
        setOwnsSystemAudioPicker(coord.ownsPicker);
        setDriverStatus(coord.initialStatus);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setDriverStatus({
            platform: process.platform,
            state: 'degraded',
            coreAudioPresent: false,
            isDefaultOutput: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
      void disposeCoord?.();
    };
  }, [lifecycle]);

  const setDriverError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setDriverStatus((cur) => ({
      platform: cur?.platform ?? process.platform,
      state: 'degraded',
      coreAudioPresent: cur?.coreAudioPresent ?? false,
      isDefaultOutput: cur?.isDefaultOutput ?? false,
      lastError: msg,
      capture: undefined,
    }));
  }, []);

  useEffect(() => {
    if (!activeRouteId || !driverStatus?.isDefaultOutput || !management) return;
    if (!hasNativeSystemAudio(management)) {
      setDriverError(new Error('Native system audio host is unavailable.'));
      return;
    }
    return management.startSystemAudio(activeRouteId, setDriverError, (capture) => {
      setDriverStatus((current) =>
        current ? { ...current, capture, lastError: undefined } : current,
      );
    });
  }, [activeRouteId, driverStatus?.isDefaultOutput, management, setDriverError]);

  return useUniversalMediaController({
    snapshot,
    preferences,
    call,
    savePreferences: (patch) => onPreferencesPatch?.(patch),
    systemDriverStatus: driverStatus,
    firstTimeHausAudioPrompt: Boolean(ownsSystemAudioPicker && driverStatus?.isDefaultOutput),
    onActiveRouteChange: setActiveRouteId,
    onInstallSystemDriver: async () => {
      setDriverStatus((cur) => ({
        platform: cur?.platform ?? process.platform,
        state: 'installing',
        coreAudioPresent: cur?.coreAudioPresent ?? false,
        isDefaultOutput: cur?.isDefaultOutput ?? false,
      }));
      try {
        setDriverStatus(await lifecycle.installDriver(true));
      } catch (err) {
        setDriverError(err);
      }
    },
    onSelectSystemAudioAsDefault: async () => {
      try {
        setDriverStatus(await lifecycle.switchOsDefaultToHausAudio());
      } catch (err) {
        setDriverError(err);
      }
    },
    restorePreviousOsOutput: async () => {
      try {
        await lifecycle.restorePreviousDefaultOutput();
        setDriverStatus(await lifecycle.probeStatus(false));
      } catch (err) {
        setDriverError(err);
      }
    },
    ...(management ? { requestHub } : {}),
  });
}

export function GpuiUniversalMediaView(props: GpuiMediaProps) {
  const { workspaceProps } = useGpuiMediaBridge(props);
  return <UniversalMediaWorkspace {...workspaceProps} initialTab={props.initialTab} />;
}

export function GpuiMediaCategoryBanner(props: GpuiMediaProps) {
  const { projection, workspaceProps } = useGpuiMediaBridge(props);
  const lead = projection.nowPlayingSessions[0];

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100), margin: insets(0, 0, 18, 0) } }}>
      {lead && (
        <NowPlayingPillBar
          session={lead}
          onExpand={() => props.onGo?.('audio')}
          onPlayPause={() => workspaceProps.onSessionPlayPause?.(lead.sessionId)}
          onOpenPicker={() => props.onGo?.('audio')}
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
        {props.onGo && (
          <HausButton
            id="open-gpui-audio-studio"
            size="sm"
            variant="plain"
            onPress={() => props.onGo?.('audio')}
          >
            <Row align="center" gapPx={6}>
              <UiIcon name="speaker" size={14} />
              <Text size={12}>Open Studio</Text>
            </Row>
          </HausButton>
        )}
      </Row>
    </Stack>
  );
}
