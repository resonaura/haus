/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '../../record.js';
import type { CameraAvailability, CameraEvent } from '../camera-history.js';
import { parseEventActivitySummary } from './activity.js';

export interface CameraHistoryPage {
  events: CameraEvent[];
  periods: CameraAvailability[];
  older: string | null;
  newer: string | null;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export function parseEvent(raw: unknown): CameraEvent | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    typeof raw.cameraId !== 'string' ||
    typeof raw.startAt !== 'number' ||
    typeof raw.endAt !== 'number' ||
    typeof raw.status !== 'string' ||
    typeof raw.duration !== 'number'
  ) {
    return undefined;
  }
  return {
    id: raw.id,
    cameraId: raw.cameraId,
    startAt: raw.startAt,
    mediaStartAt: typeof raw.mediaStartAt === 'number' ? raw.mediaStartAt : undefined,
    endAt: raw.endAt,
    status: raw.status,
    kinds: asStringArray(raw.kinds),
    duration: raw.duration,
    originalDuration: typeof raw.originalDuration === 'number' ? raw.originalDuration : undefined,
    error: typeof raw.error === 'string' ? raw.error : undefined,
    playbackInfo: isRecord(raw.playbackInfo)
      ? {
          originalCompatible: raw.playbackInfo.originalCompatible === true,
          originalPolicyVersion:
            typeof raw.playbackInfo.originalPolicyVersion === 'number'
              ? raw.playbackInfo.originalPolicyVersion
              : undefined,
          audio: raw.playbackInfo.audio === true,
        }
      : undefined,
    bytes: typeof raw.bytes === 'number' ? raw.bytes : 0,
    ...(raw.activitySummary !== undefined
      ? { activitySummary: parseEventActivitySummary(raw.activitySummary) }
      : {}),
  };
}

export function parseHistoryPage(raw: unknown): CameraHistoryPage {
  if (!isRecord(raw)) throw new Error('Invalid camera history.');
  const items = Array.isArray(raw.events) ? raw.events : Array.isArray(raw.items) ? raw.items : [];
  const availability = isRecord(raw.availability) ? raw.availability.segments : raw.availability;
  const periods: CameraAvailability[] = [];
  if (Array.isArray(availability))
    for (const item of availability) {
      if (
        isRecord(item) &&
        typeof item.cameraId === 'string' &&
        typeof item.startAt === 'number' &&
        Number.isFinite(item.startAt) &&
        typeof item.endAt === 'number' &&
        Number.isFinite(item.endAt) &&
        item.endAt > item.startAt &&
        (item.state === 'online' || item.state === 'offline' || item.state === 'unknown')
      ) {
        periods.push({
          cameraId: item.cameraId,
          startAt: item.startAt,
          endAt: item.endAt,
          state: item.state,
        });
      }
    }
  return {
    events: items.flatMap((item) => {
      const event = parseEvent(item);
      return event ? [event] : [];
    }),
    periods,
    older:
      typeof raw.nextCursor === 'string'
        ? raw.nextCursor
        : typeof raw.cursor === 'string'
          ? raw.cursor
          : null,
    newer: typeof raw.newestCursor === 'string' ? raw.newestCursor : null,
  };
}

export function mergeHistory(old: CameraHistoryPage, page: CameraHistoryPage): CameraHistoryPage {
  return {
    ...page,
    events: [
      ...new Map([...old.events, ...page.events].map((event) => [event.id, event])).values(),
    ].sort((a, b) => b.startAt - a.startAt || b.id.localeCompare(a.id)),
    periods: [
      ...new Map(
        [...old.periods, ...page.periods].map((period) => [
          `${period.cameraId}:${period.startAt}`,
          period,
        ]),
      ).values(),
    ],
  };
}
