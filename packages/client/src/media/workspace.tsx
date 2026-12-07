/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useCallback } from 'react';
import { toMediaManagementPath } from '@haus/core/media';
import type { Preferences } from '@haus/core/preferences';
import type { ManagementPort } from '@haus/core/transport';
import type { Snapshot } from '@haus/ha/types';
import { buildAction } from '@haus/ha/view/controls/action';
import {
  NowPlayingPillBar,
  UiIcon,
  UniversalMediaWorkspace,
  type HomeKitBridgeQrSvg,
  type HomeRoute,
  type MediaWorkspaceTab,
  type SystemDriverUiStatus,
} from '@haus/ui/components';
import { SolidMaterial, colorToken, corners, insets, pct } from '@haus/ui/ir';
import { HausButton, Row, Stack, Text } from '@haus/ui/primitives';
import type { DeviceControl } from '../home/model.js';
import { useUniversalMediaController } from './controller.js';
import { hasNativeSystemAudio } from './port.js';

export interface ClientSystemAudioProps {
  readonly systemDriverStatus?: SystemDriverUiStatus;
  readonly firstTimeHausAudioPrompt?: boolean;
  readonly onActiveRouteChange?: (routeId: string | undefined) => void;
  readonly onInstallSystemDriver?: () => Promise<void>;
  readonly onSelectSystemAudioAsDefault?: () => Promise<void>;
  readonly restorePreviousOsOutput?: () => Promise<void>;
}

export interface ClientMediaProps {
  readonly snapshot: Snapshot;
  readonly preferences: Preferences;
  readonly management?: ManagementPort;
  readonly initialTab?: MediaWorkspaceTab;
  readonly encodeQr?: (payload: string | undefined) => HomeKitBridgeQrSvg | undefined;
  readonly systemAudio?: ClientSystemAudioProps;
  readonly onControl: DeviceControl;
  readonly onPreferencesPatch?: (patch: Partial<Preferences>) => void;
  readonly onGo?: (route: HomeRoute) => void;
}

export function useClientMediaBridge({
  snapshot,
  preferences,
  management,
  encodeQr,
  systemAudio,
  onControl,
  onPreferencesPatch,
}: ClientMediaProps) {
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

  return useUniversalMediaController({
    snapshot,
    preferences,
    call,
    savePreferences: (patch) => onPreferencesPatch?.(patch),
    encodeQr,
    ...systemAudio,
    ...(management ? { requestHub } : {}),
  });
}

export function ConnectedUniversalMediaView(props: ClientMediaProps) {
  const { workspaceProps } = useClientMediaBridge(props);
  return <UniversalMediaWorkspace {...workspaceProps} initialTab={props.initialTab} />;
}

export function ConnectedMediaCategoryBanner(props: ClientMediaProps) {
  const { projection, workspaceProps } = useClientMediaBridge(props);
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
