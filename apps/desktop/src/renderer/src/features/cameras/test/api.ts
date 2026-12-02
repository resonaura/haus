/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { vi } from 'vitest';
import type { CameraWarmRequest } from '../../../../../shared/camera';

export function createCameraLifecycleApi() {
  const helper = vi.fn(
    async (request: {
      path: string;
      method?: string;
      data?: Record<string, unknown>;
    }): Promise<unknown> =>
      request.path.endsWith('/viewer')
        ? { answer: { type: 'answer', sdp: 'v=0\r\n' }, candidates: [] }
        : { warm: true, streamPath: '/api/cameras/camera.garden/live/index.m3u8' },
  );
  return {
    cameraSnapshot: vi.fn(async () => ({
      image: 'data:image/jpeg;base64,frame',
      receivedAt: Date.now(),
      fresh: true,
    })),
    cameraLastSnapshot: vi.fn<
      (
        entityId?: string,
      ) => Promise<{ image: string; receivedAt: number; capturedAt?: number } | null | undefined>
    >(async () => undefined),
    cameraWarm: vi.fn(async (request: CameraWarmRequest) =>
      request.action === 'open'
        ? null
        : helper({
            method: 'POST',
            path: `/api/cameras/${request.camera}/warm`,
            data: { active: request.action === 'play' },
          }),
    ),
    onEvent: vi.fn(() => () => {}),
    helper,
    request: vi.fn(async () => {
      throw new Error('HA must not process camera media.');
    }),
    subscribe: vi.fn(async () => () => {}),
  };
}
