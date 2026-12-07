/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { createCameraReconnectPort } from '@haus/client/camera';
const info = {
  cameraId: 'camera.front',
  name: 'Front',
  available: false,
  options: ['retry', 'qr'],
};
it('uses one camera-scoped endpoint and sends QR credentials in the POST body', async () => {
  const request = vi.fn(async () => info);
  const port = createCameraReconnectPort(request, 'camera.front');
  const signal = new AbortController().signal;
  await port.info(signal);
  await port.request({ action: 'qr-poll', token: 'private-test' }, signal);
  expect(request.mock.calls).toEqual([
    [{ method: 'GET', path: '/api/cameras/camera.front/reconnect' }, signal],
    [
      {
        method: 'POST',
        path: '/api/cameras/camera.front/reconnect',
        data: { action: 'qr-poll', token: 'private-test' },
      },
      signal,
    ],
  ]);
});
it('retains the existing Electron QR provider adapter only for an older Hub route', async () => {
  const native = vi.fn(async () => ({ loggedIn: false, region: 'us', regions: [] }));
  const port = createCameraReconnectPort(
    async () => {
      throw Error('The Hub request failed (404).');
    },
    'camera.front',
    { bridgeId: 'old-bridge', name: 'Front', request: native },
  );
  const signal = new AbortController().signal;
  expect((await port.info(signal)).options).toContain('qr');
  await port.request({ action: 'qr-state' }, signal);
  expect(native).toHaveBeenCalledExactlyOnceWith({
    operation: 'loginState',
    bridgeId: 'old-bridge',
  });
});
it.each([
  'The Hub request failed (403: administrator_required).',
  'The Hub request failed (404: camera_not_found).',
])(
  'never bypasses authorization or a removed camera through the legacy adapter (%s)',
  async (message) => {
    const native = vi.fn(async () => ({}));
    const port = createCameraReconnectPort(
      async () => {
        throw Error(message);
      },
      'camera.front',
      { bridgeId: 'other', name: 'Front', request: native },
    );
    await expect(
      port.request({ action: 'qr-state' }, new AbortController().signal),
    ).rejects.toThrow(message);
    expect(native).not.toHaveBeenCalled();
  },
);
it('drops a late response after the view closes', async () => {
  const handlers: { resolve?: (value: unknown) => void } = {};
  const pending = {
    promise: new Promise<unknown>((resolve) => {
      handlers.resolve = resolve;
    }),
  };
  const port = createCameraReconnectPort(async () => pending.promise, 'camera.front');
  const scope = new AbortController();
  const opening = port.info(scope.signal);
  scope.abort();
  if (!handlers.resolve) throw Error('Fixture promise was not initialized');
  handlers.resolve(info);
  await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
});
