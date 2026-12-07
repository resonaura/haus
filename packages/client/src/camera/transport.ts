/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { isRecord } from '@haus/core/record';
import {
  asStringArray,
  parseActivityProfile,
  parseActivityTargets,
  parseCameraActivityMap,
  parseCameraSpotlight,
  parseEvent,
  parseEventActivityMap,
  parseHistoryPage,
  parseKnownPerson,
  recordingDay,
  recordingMonthBoundaries,
  type ActivityKnownPerson,
  type CameraActivityMap,
  type CameraAvailability,
  type CameraDeviceConfig,
  type CameraEventActivityMap,
  type CameraHomeKitStatus,
  type CameraOperatingControl,
} from '@haus/core/transport';
import type { CameraClientApi, CameraHttpViewer, CameraQrEncoder } from './ports.js';
import { createCameraReconnectPort } from './reconnect.js';

function parseOperating(raw: unknown): CameraDeviceConfig['operating'] | undefined {
  if (!isRecord(raw)) return undefined;
  const parseEntry = (entry: unknown): CameraOperatingControl | undefined => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.available !== 'boolean' ||
      typeof entry.value !== 'boolean'
    ) {
      return undefined;
    }
    return { id: entry.id, available: entry.available, value: entry.value };
  };
  return {
    indicator: parseEntry(raw.indicator),
    nightVision: parseEntry(raw.nightVision),
  };
}

function parseHomeKit(raw: unknown): CameraHomeKitStatus | undefined {
  if (
    !isRecord(raw) ||
    typeof raw.enabled !== 'boolean' ||
    typeof raw.processor !== 'string' ||
    typeof raw.state !== 'string'
  ) {
    return undefined;
  }
  const state = ['off', 'waiting', 'pairing', 'paired', 'unavailable'].includes(raw.state)
    ? (raw.state as CameraHomeKitStatus['state'])
    : 'unavailable';
  return {
    enabled: raw.enabled,
    processor: raw.processor,
    state,
    recording: raw.recording === true,
    prebufferReady: raw.prebufferReady === true,
    processorName: typeof raw.processorName === 'string' ? raw.processorName : undefined,
    talkback: raw.talkback === true,
    paired: typeof raw.paired === 'boolean' ? raw.paired : undefined,
    pairingManagement:
      typeof raw.pairingManagement === 'boolean' ? raw.pairingManagement : undefined,
    message: typeof raw.message === 'string' ? raw.message : undefined,
  };
}

function parseCameraConfig(raw: unknown): CameraDeviceConfig | undefined {
  if (!isRecord(raw) || typeof raw.id !== 'string') return undefined;
  const motion = isRecord(raw.motionDetection)
    ? {
        enabled: raw.motionDetection.enabled === true,
        processor:
          typeof raw.motionDetection.processor === 'string'
            ? raw.motionDetection.processor
            : undefined,
        mode: raw.motionDetection.mode === 'motion' ? ('motion' as const) : ('objects' as const),
        targets: parseActivityTargets(raw.motionDetection.targets),
        recognizePeople:
          typeof raw.motionDetection.recognizePeople === 'boolean'
            ? raw.motionDetection.recognizePeople
            : undefined,
        personIds: Array.isArray(raw.motionDetection.personIds)
          ? asStringArray(raw.motionDetection.personIds)
          : undefined,
        recordMap:
          typeof raw.motionDetection.recordMap === 'boolean'
            ? raw.motionDetection.recordMap
            : undefined,
        performanceProfile: parseActivityProfile(raw.motionDetection.performanceProfile),
        minConfidence:
          typeof raw.motionDetection.minConfidence === 'number' &&
          Number.isFinite(raw.motionDetection.minConfidence)
            ? raw.motionDetection.minConfidence
            : undefined,
      }
    : undefined;
  return {
    id: raw.id,
    enabled: raw.enabled === true,
    aliases: asStringArray(raw.aliases),
    talkAvailable: raw.talkAvailable === true,
    motionDetection: motion,
    motionStatus:
      isRecord(raw.motionStatus) && typeof raw.motionStatus.state === 'string'
        ? {
            state: raw.motionStatus.state,
            fresh: raw.motionStatus.fresh === true,
            processor:
              typeof raw.motionStatus.processor === 'string'
                ? raw.motionStatus.processor
                : undefined,
            processors: Array.isArray(raw.motionStatus.processors)
              ? raw.motionStatus.processors.flatMap((item) =>
                  isRecord(item) && typeof item.value === 'string' && typeof item.label === 'string'
                    ? [{ value: item.value, label: item.label, disabled: item.disabled === true }]
                    : [],
                )
              : [],
          }
        : undefined,
    operating: parseOperating(raw.operating),
    homekit: parseHomeKit(raw.homekit),
    spotlight: parseCameraSpotlight(raw.spotlight),
  };
}

export function createCameraClientApi(
  createViewer: (hub: string) => CameraHttpViewer,
  hub: string,
  options?: { readonly encodeQr?: CameraQrEncoder },
): CameraClientApi {
  let cachedViewer: CameraHttpViewer | undefined;
  const viewer = () => {
    cachedViewer ??= createViewer(hub);
    return cachedViewer;
  };

  return {
    reconnect: (cameraId) =>
      createCameraReconnectPort(
        (input, signal) => viewer().request(input, signal),
        cameraId,
        undefined,
        options?.encodeQr,
      ),
    async availability() {
      const res = await viewer().request({ method: 'GET', path: '/api/availability' });
      if (!isRecord(res)) return { installed: false };
      return {
        installed: res.installed === true,
        state: typeof res.state === 'string' ? res.state : undefined,
      };
    },
    async listEvents(cameraId, query) {
      return (await this.historyPage(cameraId, query)).events;
    },
    async historyPage(cameraId, query) {
      const params = new URLSearchParams({ camera_id: cameraId, limit: '100' });
      for (const key of ['from', 'to', 'kind', 'status', 'cursor', 'direction'] as const) {
        const value = query[key];
        if (value !== undefined && value !== 'all') params.set(key, String(value));
      }
      return parseHistoryPage(
        await viewer().request({ method: 'GET', path: `/api/events?${params}` }),
      );
    },
    async recordedDays(cameraId, month) {
      const params = new URLSearchParams({
        camera_id: cameraId,
        boundaries: recordingMonthBoundaries(month).join(','),
      });
      const res = await viewer().request({ method: 'GET', path: `/api/events/calendar?${params}` });
      if (
        !isRecord(res) ||
        !Array.isArray(res.days) ||
        !res.days.every((day): day is number => typeof day === 'number' && Number.isFinite(day))
      ) {
        throw new Error('The Hub returned invalid recording dates.');
      }
      return res.days.map((day) => recordingDay(day));
    },
    async loadSettings(cameraId) {
      const res = await viewer().request({ method: 'GET', path: '/api/cameras' });
      if (!isRecord(res) || !Array.isArray(res.cameras)) return undefined;
      const configs = res.cameras.flatMap((item) => {
        const parsed = parseCameraConfig(item);
        return parsed ? [parsed] : [];
      });
      return configs.find((cam) => cam.id === cameraId || cam.aliases?.includes(cameraId));
    },
    async patchSettings(cameraId, patch) {
      await viewer().request({
        method: 'PATCH',
        path: `/api/cameras/${cameraId}`,
        data: patch,
      });
    },
    async startManualRecording(cameraId) {
      const res = await viewer().request({
        method: 'POST',
        path: `/api/cameras/${cameraId}/record`,
        data: {},
      });
      return parseEvent(res);
    },
    async prepareRecording(eventId) {
      await viewer().request({
        method: 'GET',
        path: `/api/events/${eventId}/prepare`,
      });
    },
    async setOperatingControl(cameraId, control, entityId, value) {
      await viewer().request({
        method: 'POST',
        path: `/api/cameras/${cameraId}/operating`,
        data: { control, entityId, value },
      });
    },
    async setSpotlight(cameraId, entityId, value) {
      await viewer().request({
        method: 'POST',
        path: `/api/cameras/${encodeURIComponent(cameraId)}/spotlight`,
        data: { entityId, ...value },
      });
    },
    async setHomeKit(cameraId, enabled, processor = 'auto') {
      const res = await viewer().request({
        method: 'POST',
        path: `/api/cameras/${cameraId}/homekit`,
        data: { enabled, processor },
      });
      return parseHomeKit(res);
    },
    async startHomeKitPairing(cameraId) {
      const res = await viewer().request({
        method: 'POST',
        path: `/api/cameras/${cameraId}/homekit/pair`,
        data: {},
      });
      if (isRecord(res) && res.paired === false && typeof res.code === 'string') {
        const setupUri =
          typeof res.setupUri === 'string'
            ? res.setupUri
            : typeof res.uri === 'string'
              ? res.uri
              : undefined;
        return {
          paired: false,
          code: res.code,
          setupUri,
          expiresAt: typeof res.expiresAt === 'number' ? res.expiresAt : undefined,
        };
      }
      return { paired: isRecord(res) && res.paired === true };
    },
    async closeHomeKitPairing(cameraId) {
      await viewer().request({
        method: 'POST',
        path: `/api/cameras/${cameraId}/homekit/close`,
        data: {},
      });
    },
    async resetHomeKitPairing(cameraId) {
      await viewer().request({
        method: 'POST',
        path: `/api/cameras/${cameraId}/homekit/reset`,
        data: {},
      });
    },
    clear() {
      cachedViewer?.clear();
      cachedViewer = undefined;
    },
  };
}

export async function fetchEventActivityMap(
  viewer: CameraHttpViewer,
  eventId: string,
  signal?: AbortSignal,
): Promise<CameraEventActivityMap | undefined> {
  const res = await viewer.request({ method: 'GET', path: `/api/events/${eventId}/map` }, signal);
  return parseEventActivityMap(res);
}

export async function fetchCameraActivityMap(
  viewer: CameraHttpViewer,
  cameraId: string,
  query?: { readonly kind?: string; readonly personId?: string; readonly limit?: number },
  signal?: AbortSignal,
): Promise<CameraActivityMap | undefined> {
  const params = new URLSearchParams();
  if (query?.kind && query.kind !== 'all') params.set('kind', query.kind);
  if (query?.personId) params.set('person_id', query.personId);
  if (query?.limit !== undefined) params.set('limit', String(query.limit));
  const suffix = params.size ? `?${params}` : '';
  const res = await viewer.request(
    { method: 'GET', path: `/api/cameras/${cameraId}/activity-map${suffix}` },
    signal,
  );
  return parseCameraActivityMap(res);
}

export async function fetchKnownPeople(
  viewer: CameraHttpViewer,
  signal?: AbortSignal,
): Promise<ActivityKnownPerson[]> {
  const res = await viewer.request({ method: 'GET', path: '/api/activity/people' }, signal);
  if (!isRecord(res) || !Array.isArray(res.people)) return [];
  return res.people.flatMap((item) => {
    const parsed = parseKnownPerson(item);
    return parsed ? [parsed] : [];
  });
}

export type { CameraAvailability };
