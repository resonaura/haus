/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { formatEventKindLabel, recordingStart, type CameraEvent } from '@haus/core/transport';
import { formatDuration } from '../../formatters/index.js';
import { useMemo } from 'react';
import type { HostCameraFilmstripProps } from '../../renderers/camera/filmstrip.js';
import { CameraFilmstrip } from './filmstrip.js';
import { corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { GradientMaterial, SolidMaterial } from '../../ir/materials.js';
import { Box, Pressable, Row, Stack, Text } from '../../primitives/index.js';
import { cameraGlass } from './surfaces.js';
import { UiIcon } from '../icon.js';

export interface PortableCameraEventItem {
  readonly id: string;
  readonly startAt: number;
  readonly endAt: number;
  readonly mediaStartAt?: number;
  readonly duration?: number;
  readonly timeLabel: string;
  readonly durationLabel: string;
  readonly kinds: readonly string[];
  readonly rawKinds?: readonly string[];
  readonly status: string;
  readonly selected?: boolean;
  readonly thumbnailSrc?: string;
}

export function cameraEventItems(
  events: readonly CameraEvent[],
  selectedId?: string,
  thumbnail?: (event: CameraEvent, index: number) => string,
): PortableCameraEventItem[] {
  return events.map((event, index) => ({
    id: event.id,
    startAt: event.startAt,
    endAt: event.endAt,
    duration: event.duration,
    mediaStartAt: event.mediaStartAt,
    timeLabel: new Date(event.startAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    durationLabel: formatDuration(event.duration),
    kinds: event.kinds.map(formatEventKindLabel),
    rawKinds: event.kinds,
    status: event.status,
    selected: selectedId === event.id,
    thumbnailSrc: thumbnail?.(event, index),
  }));
}

export function cameraRecordingClock(
  event: Pick<CameraEvent, 'startAt' | 'mediaStartAt'> | undefined,
  seconds: number,
) {
  if (!event) return undefined;
  const at = new Date(recordingStart(event) + seconds * 1000);
  return {
    time: at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    day: at.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }),
  };
}

export function CameraOverlayTimeline({
  events,
  hasSelection,
  playing,
  selectedTimeClock,
  selectedDayClock,
  unavailableMessage,
  onTogglePlay,
  onBackToLive,
  onSelectEvent,
  onScrubEvent,
  onScrubStart,
  playbackSeconds = 0,
  readPlaybackClock,
  thumbnailSource,
}: {
  readonly events: readonly PortableCameraEventItem[];
  readonly hasSelection: boolean;
  readonly playing?: boolean;
  readonly selectedTimeClock?: string;
  readonly selectedDayClock?: string;
  readonly unavailableMessage?: string;
  readonly onTogglePlay?: () => void;
  readonly onBackToLive: () => void;
  readonly playbackSeconds?: number;
  readonly onScrubEvent?: HostCameraFilmstripProps['onScrub'];
  readonly onScrubStart?: () => void;
  readonly readPlaybackClock?: HostCameraFilmstripProps['readPlaybackClock'];
  readonly thumbnailSource?: HostCameraFilmstripProps['thumbnailSource'];
  readonly onSelectEvent: (id: string) => void;
}) {
  const offline = useMemo(() => [], []);
  const clips = useMemo(
    () =>
      events.map((item) => ({
        ...item,
        duration: item.duration ?? Math.max(0.01, (item.endAt - item.startAt) / 1000),
        kinds: [...(item.rawKinds ?? item.kinds)],
      })),
    [events],
  );
  const selected = clips.find((item) => item.selected);
  return (
    <Stack align="center" gapPx={8} style={{ layout: { width: pct(100) } }}>
      {hasSelection && selectedTimeClock && (
        <Stack align="center" gapPx={1} style={{ pointerEvents: 'none' }}>
          <Text
            size={15}
            weight={700}
            style={{ typography: { size: 15, weight: 700, color: rgba(255, 255, 255, 0.98) } }}
          >
            {selectedTimeClock}
          </Text>
          {selectedDayClock && (
            <Text size={11} style={{ typography: { size: 11, color: rgba(255, 255, 255, 0.72) } }}>
              {selectedDayClock}
            </Text>
          )}
        </Stack>
      )}

      <Row
        align="center"
        gapPx={9}
        style={{
          layout: {
            position: 'relative',
            width: pct(100),
            maxWidth: px(860),
            minHeight: px(54),
            padding: insets(2, 9),
          },
          material: cameraGlass(0, 22),
          border: { width: 1, color: rgba(255, 255, 255, 0.12) },
          corners: corners(19),
        }}
      >
        <Box
          ariaHidden
          style={{
            layout: { position: 'absolute', inset: insets(0) },
            pointerEvents: 'none',
            corners: corners(19),
            material: new GradientMaterial(
              [
                { offset: 0, color: rgba(24, 24, 24, 0.84) },
                { offset: 1, color: rgba(8, 8, 8, 0.78) },
              ],
              130,
            ),
          }}
        />
        {hasSelection && onTogglePlay && (
          <Pressable
            id="camera-overlay-play"
            ariaLabel={playing ? 'Pause recording' : 'Play recording'}
            onActivate={onTogglePlay}
            style={{
              layout: {
                width: px(34),
                height: px(34),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              corners: corners(9),
              states: { hover: { material: new SolidMaterial(rgba(255, 255, 255, 0.1)) } },
            }}
          >
            <Box style={{ pointerEvents: 'none' }}>
              <UiIcon name={playing ? 'pause' : 'play'} size={15} color="#ffffff" />
            </Box>
          </Pressable>
        )}

        {events.length > 0 ? (
          <Box style={{ layout: { flexGrow: 1, minWidth: px(0), overflow: 'hidden' } }}>
            <CameraFilmstrip
              events={clips}
              offline={offline}
              selected={selected}
              playback={{
                seconds: playbackSeconds,
                duration: selected?.duration ?? 0,
                playing: Boolean(playing),
              }}
              readPlaybackClock={readPlaybackClock}
              onScrubStart={onScrubStart}
              thumbnailSource={
                thumbnailSource ??
                ((id) => events.find((item) => item.id === id)?.thumbnailSrc ?? '')
              }
              onSelect={onSelectEvent}
              onScrub={onScrubEvent ?? ((id) => onSelectEvent(id))}
            />
          </Box>
        ) : (
          <Stack
            gapPx={1}
            justify="center"
            style={{
              layout: {
                flexGrow: 1,
                minWidth: px(0),
                minHeight: px(48),
                padding: insets(0, 6),
              },
            }}
          >
            <Text
              size={11}
              weight={600}
              style={{ typography: { color: rgba(255, 255, 255, 0.94) } }}
            >
              Your home has a memory.
            </Text>
            <Text size={9.5} style={{ typography: { color: rgba(255, 255, 255, 0.62) } }}>
              {unavailableMessage ?? 'No recordings captured on this day.'}
            </Text>
          </Stack>
        )}

        <Pressable
          id="camera-back-live"
          ariaPressed={!hasSelection}
          onActivate={onBackToLive}
          style={{
            layout: {
              minWidth: px(54),
              height: px(34),
              padding: insets(0, 14),
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            },
            corners: corners(9),
            material: new SolidMaterial(
              hasSelection ? rgba(255, 255, 255, 0.14) : rgba(255, 255, 255, 0.96),
            ),
          }}
        >
          <Text
            size={11.5}
            weight={600}
            style={{
              pointerEvents: 'none',
              typography: {
                size: 11.5,
                weight: 600,
                color: hasSelection ? rgba(255, 255, 255, 0.96) : rgba(23, 23, 23, 1),
              },
            }}
          >
            Live
          </Text>
        </Pressable>
      </Row>
    </Stack>
  );
}
