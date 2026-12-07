/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ManagementPort } from '../transport/config-editor.js';

export const MEDIA_API_PATHS = {
  overview: '/api/media/overview',
  physicalOutputs: '/api/media/physical-outputs',
  deviceProfiles: '/api/media/device-profiles',
  receiver: '/api/media/receiver',
  routes: '/api/media/routes',
  routeStop: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/stop`,
  routeRest: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}`,
  routePcm: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/pcm`,
  routeUplink: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/uplink`,
  routeVolume: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/volume`,
  routeMute: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/mute`,
  routeEndpointVolume: (routeId: string) =>
    `/api/media/routes/${encodeURIComponent(routeId)}/endpoint-volume`,
  emergencyStop: '/api/media/emergency-stop',
  routeSync: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/sync`,
  routeSyncMode: (routeId: string) => `/api/media/routes/${encodeURIComponent(routeId)}/sync/mode`,
  routeSyncOffset: (routeId: string) =>
    `/api/media/routes/${encodeURIComponent(routeId)}/sync/offset`,
  routeSyncClock: (routeId: string) =>
    `/api/media/routes/${encodeURIComponent(routeId)}/sync/clock`,
  bluetooth: '/api/media/bluetooth',
  bluetoothScan: '/api/media/bluetooth/scan',
  bluetoothPair: '/api/media/bluetooth/pair',
  bluetoothConnect: '/api/media/bluetooth/connect',
  bluetoothDisconnect: '/api/media/bluetooth/disconnect',
  bluetoothForget: '/api/media/bluetooth/forget',
  bluetoothReceiver: '/api/media/bluetooth/receiver',
  bluetoothReceiverDiscoverable: '/api/media/bluetooth/receiver/discoverable',
  calibrationSessions: '/api/media/calibration/sessions',
  calibrationSession: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}`,
  calibrationClaim: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/claim`,
  calibrationConnectMic: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/connect-mic`,
  calibrationAmbient: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/ambient`,
  calibrationProbe: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/probe`,
  calibrationMeasurement: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/measurement`,
  calibrationApply: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/apply`,
  calibrationFinalize: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/finalize`,
  calibrationCancel: (sessionId: string) =>
    `/api/media/calibration/sessions/${encodeURIComponent(sessionId)}/cancel`,
  calibrationProfiles: '/api/media/calibration/profiles',
  calibrationCertificate: '/api/media/calibration/cert.pem',
  intercomCalls: '/api/media/intercom/calls',
  intercomStop: (callId: string) => `/api/media/intercom/calls/${encodeURIComponent(callId)}/stop`,
  intercomHeartbeat: (callId: string) =>
    `/api/media/intercom/calls/${encodeURIComponent(callId)}/heartbeat`,
  intercomAudio: (callId: string) =>
    `/api/media/intercom/calls/${encodeURIComponent(callId)}/audio`,
  intercomRest: (callId: string) => `/api/media/intercom/calls/${encodeURIComponent(callId)}`,
  intercomEmergencyStop: '/api/media/intercom/emergency-stop',
  testTone: '/api/media/test-tone',
  airplayPairStart: '/api/media/airplay/pair/start',
  airplayPairConfirm: '/api/media/airplay/pair/confirm',
  airplayPairCancel: '/api/media/airplay/pair/cancel',
  nearbyAuthorize: '/api/media/nearby/authorize',
  identityRules: '/api/media/identity-rules',
} as const;

/** Strips `/api/` prefix for GPUIX `ManagementPort.management({ method, path })` calls. */
export function toMediaManagementPath(apiPath: string): string {
  return apiPath.startsWith('/api/') ? apiPath.slice(5) : apiPath;
}

/** Forwards a media management request to the Hub HTTP API client. */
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

export const MEDIA_SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:@-]{0,160}$/;

/** Native worker evidence; absent driver metadata remains unknown. Contains no PCM or credentials. */
export interface NativeDriverPcmDiagnostics {
  readonly source: 'virtual-output';
  readonly backend: 'driver-ipc';
  readonly driverUid: string | null;
  readonly selectedDriverUid: string | null;
  readonly driverVersion: string | null;
  readonly ipcAbiVersion: number | null;
  readonly sampleRate: number;
  readonly channels: number;
  readonly sampleFormat: 'float32le';
  readonly ringOccupancyFrames: number | null;
  readonly maxRingOccupancyFrames?: number | null;
  readonly readFrame: number | null;
  readonly writeFrame: number | null;
  readonly epoch: number | null;
  readonly producerRunning: boolean | null;
  readonly consumerConnected: boolean | null;
  readonly staleFrames: number | null;
  readonly overruns: number | null;
  readonly underruns: number | null;
  readonly lastHostTime: number | null;
}

export function isValidMediaSafeId(value: unknown): value is string {
  return typeof value === 'string' && MEDIA_SAFE_ID_RE.test(value);
}

export interface HostMediaServiceAction {
  readonly domain: string;
  readonly service: string;
  readonly target?: Readonly<Record<string, unknown>>;
  readonly service_data?: Readonly<Record<string, unknown>>;
}

/** Host media management port adding native system-audio capture and optional service calls. */
export interface HostMediaManagementPort extends ManagementPort {
  startSystemAudio(
    routeId: string,
    onError: (error: unknown) => void,
    onDiagnostics?: (diagnostics: NativeDriverPcmDiagnostics) => void,
  ): () => void;
  callService?(action: HostMediaServiceAction): Promise<unknown>;
}

export function hasNativeSystemAudio(port: ManagementPort): port is HostMediaManagementPort {
  return 'startSystemAudio' in port && typeof port.startSystemAudio === 'function';
}
