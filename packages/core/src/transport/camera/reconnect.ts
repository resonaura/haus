/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { isRecord } from '../../record.js';

export interface CameraReconnectInfo {
  readonly cameraId: string;
  readonly name: string;
  readonly available: boolean;
  readonly options: readonly ('retry' | 'qr')[];
  readonly provider?: string;
}

export type CameraReconnectRequest =
  | { readonly action: 'retry' }
  | { readonly action: 'qr-state' }
  | { readonly action: 'qr-start'; readonly region?: string }
  | { readonly action: 'qr-poll'; readonly token: string };

export interface CameraQrState {
  readonly loggedIn: boolean;
  readonly region: string;
  readonly regions: readonly { readonly id: string; readonly name: string }[];
}
export interface CameraQrChallenge {
  readonly token: string;
  readonly qrPayload: string;
}
export interface CameraQrPoll {
  readonly loggedIn: boolean;
  readonly error?: string;
}

export function isCameraReconnectRequest(value: unknown): value is CameraReconnectRequest {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (value.action === 'retry' || value.action === 'qr-state') return keys.length === 1;
  if (value.action === 'qr-start')
    return (
      keys.every((key) => key === 'action' || key === 'region') &&
      (value.region === undefined ||
        (typeof value.region === 'string' && /^[a-z]{2}$/.test(value.region)))
    );
  return (
    value.action === 'qr-poll' &&
    keys.length === 2 &&
    typeof value.token === 'string' &&
    value.token.length > 0 &&
    value.token.length <= 512 &&
    !/\s/.test(value.token)
  );
}

export function parseCameraReconnectInfo(value: unknown): CameraReconnectInfo {
  if (
    !isRecord(value) ||
    typeof value.cameraId !== 'string' ||
    !/^camera\.[a-z0-9_]+$/.test(value.cameraId) ||
    typeof value.name !== 'string' ||
    typeof value.available !== 'boolean' ||
    !Array.isArray(value.options) ||
    !value.options.every((option) => option === 'retry' || option === 'qr') ||
    (value.provider !== undefined && typeof value.provider !== 'string')
  )
    throw Error('invalid_camera_reconnect_response');
  return {
    cameraId: value.cameraId,
    name: value.name,
    available: value.available,
    options: value.options,
    provider: value.provider,
  };
}

export function parseCameraQrState(value: unknown): CameraQrState {
  if (
    !isRecord(value) ||
    typeof value.loggedIn !== 'boolean' ||
    typeof value.region !== 'string' ||
    !Array.isArray(value.regions) ||
    value.regions.length > 32
  )
    throw Error('invalid_camera_qr_state');
  const regions = value.regions.map((region: unknown) => {
    if (
      !isRecord(region) ||
      typeof region.id !== 'string' ||
      !/^[a-z]{2}$/.test(region.id) ||
      typeof region.name !== 'string' ||
      region.name.length > 100
    )
      throw Error('invalid_camera_qr_state');
    return { id: region.id, name: region.name };
  });
  return { loggedIn: value.loggedIn, region: value.region, regions };
}

export function parseCameraQrChallenge(value: unknown): CameraQrChallenge {
  if (
    !isRecord(value) ||
    !isCameraReconnectRequest({ action: 'qr-poll', token: value.token }) ||
    typeof value.qrPayload !== 'string' ||
    !value.qrPayload.trim() ||
    value.qrPayload.length > 4096 ||
    typeof value.token !== 'string'
  )
    throw Error('invalid_camera_qr_challenge');
  return { token: value.token, qrPayload: value.qrPayload };
}

export function parseCameraQrPoll(value: unknown): CameraQrPoll {
  if (
    !isRecord(value) ||
    typeof value.loggedIn !== 'boolean' ||
    (value.error !== undefined && typeof value.error !== 'string')
  )
    throw Error('invalid_camera_qr_poll');
  return { loggedIn: value.loggedIn, ...(value.error ? { error: value.error } : {}) };
}
