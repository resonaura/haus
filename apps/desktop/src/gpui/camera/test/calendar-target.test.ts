/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import {
  activeCameraCalendarDay,
  resolveCalendarTimelineTarget,
  type CameraEvent,
} from '@haus/core/transport';
import { describe, expect, it } from 'vitest';

function clip(id: string, isoLocal: string, status = 'ready'): CameraEvent {
  const startAt = new Date(isoLocal).getTime();
  return {
    id,
    cameraId: 'camera.outdoor_camera',
    startAt,
    endAt: startAt + 15_000,
    status,
    kinds: ['motion'],
    duration: 15,
    bytes: 1_000_000,
  };
}

describe('resolveCalendarTimelineTarget', () => {
  const events: CameraEvent[] = [
    // Intentionally unsorted to verify chronological ordering.
    clip('dec5-late', '2026-12-05T19:10:00'),
    clip('dec3-second', '2026-12-03T14:00:00'),
    clip('dec5-first', '2026-12-05T08:15:00'),
    clip('dec3-failed', '2026-12-03T07:00:00', 'failed'),
    clip('dec3-first', '2026-12-03T09:30:00'),
  ];

  it('selects the earliest ready video of the chosen date', () => {
    expect(resolveCalendarTimelineTarget(events, '2026-12-03')).toEqual({
      kind: 'event',
      eventId: 'dec3-first',
    });
    expect(resolveCalendarTimelineTarget(events, '2026-12-05')).toEqual({
      kind: 'event',
      eventId: 'dec5-first',
    });
  });

  it('falls forward to the earliest video of the nearest day after a date with no recordings', () => {
    expect(resolveCalendarTimelineTarget(events, '2026-12-04')).toEqual({
      kind: 'event',
      eventId: 'dec5-first',
    });
    expect(resolveCalendarTimelineTarget(events, '2026-12-01')).toEqual({
      kind: 'event',
      eventId: 'dec3-first',
    });
  });

  it('falls back to Live when there are no recordings on or after the chosen date', () => {
    expect(resolveCalendarTimelineTarget(events, '2026-12-06')).toEqual({ kind: 'live' });
    expect(resolveCalendarTimelineTarget([], '2026-12-03')).toEqual({ kind: 'live' });
  });
});

describe('activeCameraCalendarDay', () => {
  const dec3Clip = clip('dec3-first', '2026-12-03T09:30:00');

  it('shows the active recording date when a recording is playing', () => {
    expect(
      activeCameraCalendarDay({
        selectedRecording: dec3Clip,
        expanded: false,
        eventsDay: '2026-12-05',
        today: '2026-12-06',
      }),
    ).toBe('2026-12-03');
    expect(
      activeCameraCalendarDay({
        selectedRecording: dec3Clip,
        expanded: true,
        eventsDay: '2026-12-05',
        today: '2026-12-06',
      }),
    ).toBe('2026-12-03');
  });

  it('shows today when no recording is playing in Live view', () => {
    expect(
      activeCameraCalendarDay({
        selectedRecording: undefined,
        expanded: false,
        eventsDay: '2026-12-03',
        today: '2026-12-06',
      }),
    ).toBe('2026-12-06');
  });

  it('shows the browsed Events sheet day when no recording is playing in Events view', () => {
    expect(
      activeCameraCalendarDay({
        selectedRecording: undefined,
        expanded: true,
        eventsDay: '2026-12-04',
        today: '2026-12-06',
      }),
    ).toBe('2026-12-04');
  });
});
