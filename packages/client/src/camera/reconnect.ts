/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { parseCameraReconnectInfo, type CameraReconnectRequest } from '@haus/core/transport';
import type { CameraReconnectPort } from '@haus/ui/components';
import type { CameraQrEncoder } from './ports.js';

export type CameraReconnectTransport = (
  input: { method: 'GET' | 'POST'; path: string; data?: Record<string, unknown> },
  signal?: AbortSignal,
) => Promise<unknown>;

export type CameraLegacyReconnectRequest =
  | { operation: 'preview'; bridgeId: string }
  | { operation: 'loginState'; bridgeId: string }
  | { operation: 'loginQrStart'; bridgeId: string; region?: string }
  | { operation: 'loginQrPoll'; bridgeId: string; token: string };

export interface CameraLegacyReconnectOptions {
  readonly bridgeId: string;
  readonly name: string;
  readonly request: (input: CameraLegacyReconnectRequest) => Promise<unknown>;
}

export function createCameraReconnectPort(
  request: CameraReconnectTransport,
  cameraId: string,
  legacy?: CameraLegacyReconnectOptions,
  encodeQr?: CameraQrEncoder,
): CameraReconnectPort {
  if (!/^camera\.[a-z0-9_]+$/.test(cameraId)) throw Error('invalid_camera_id');
  const path = `/api/cameras/${cameraId}/reconnect`;
  let mode: 'camera' | 'legacy' | 'retry' | undefined;
  const info: CameraReconnectPort['info'] = async (signal) => {
    signal.throwIfAborted();
    try {
      const value = await request({ method: 'GET', path }, signal);
      signal.throwIfAborted();
      mode = 'camera';
      return parseCameraReconnectInfo(value);
    } catch (error) {
      signal.throwIfAborted();
      if (
        !(error instanceof Error) ||
        !/\b404\b/.test(error.message) ||
        /camera[_ ]not[_ ]found/i.test(error.message)
      )
        throw error;
      if (legacy) {
        mode = 'legacy';
        return {
          cameraId,
          name: legacy.name,
          available: false,
          provider: 'tuya',
          options: ['retry', 'qr'],
        };
      }
      const response = await request({ method: 'GET', path: '/api/cameras' }, signal);
      signal.throwIfAborted();
      if (
        !response ||
        typeof response !== 'object' ||
        !('cameras' in response) ||
        !Array.isArray(response.cameras) ||
        !response.cameras.some(
          (camera: unknown) =>
            camera && typeof camera === 'object' && 'id' in camera && camera.id === cameraId,
        )
      )
        throw error;
      mode = 'retry';
      return { cameraId, name: 'Camera', available: false, options: ['retry'] };
    }
  };
  return {
    info,
    async request(input: CameraReconnectRequest, signal) {
      signal.throwIfAborted();
      if (!mode) await info(signal);
      let value: unknown;
      if (mode === 'legacy' && legacy) {
        const bridgeId = legacy.bridgeId;
        value = await legacy.request(
          input.action === 'retry'
            ? { operation: 'preview', bridgeId }
            : input.action === 'qr-state'
              ? { operation: 'loginState', bridgeId }
              : input.action === 'qr-start'
                ? { operation: 'loginQrStart', bridgeId, region: input.region }
                : { operation: 'loginQrPoll', bridgeId, token: input.token },
        );
      } else if (mode === 'retry') {
        if (input.action !== 'retry') throw Error('camera_qr_unsupported');
        value = await request({ method: 'GET', path: '/api/cameras' }, signal);
      } else value = await request({ method: 'POST', path, data: { ...input } }, signal);
      signal.throwIfAborted();
      return value;
    },
    encodeQr: (payload) => encodeQr?.(payload),
  };
}
