/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it } from 'vitest';
import { validateHubServiceRequest } from '../../src/hub/request.js';
import {
  isCameraReconnectRequest,
  parseCameraQrState,
  parseCameraReconnectInfo,
} from '../../src/transport/camera/reconnect.js';
const path = '/api/cameras/camera.front/reconnect';
it('validates the camera endpoint with discriminated bounded parameters', () => {
  for (const data of [
    { action: 'retry' },
    { action: 'qr-state' },
    { action: 'qr-start', region: 'us' },
    { action: 'qr-poll', token: 'fixture' },
  ])
    expect(validateHubServiceRequest({ method: 'POST', path, data }).data).toEqual(data);
  expect(validateHubServiceRequest({ method: 'GET', path }).path).toBe(path);
  for (const data of [
    { action: 'reset' },
    { action: 'qr-state', bridgeId: 'other' },
    { action: 'qr-start', region: '../us' },
    { action: 'qr-poll', token: 'x'.repeat(513) },
    { action: 'qr-poll', token: 'a\nb' },
  ])
    expect(isCameraReconnectRequest(data)).toBe(false);
});
it('rejects malformed metadata from another implementation without coercion', () => {
  expect(() =>
    parseCameraReconnectInfo({ cameraId: 'front', name: 'Front', available: 1, options: ['qr'] }),
  ).toThrow();
  expect(() => parseCameraQrState({ loggedIn: 'true', region: 'us', regions: [] })).toThrow();
  expect(() =>
    parseCameraQrState({ loggedIn: false, region: 'us', regions: [{ id: '../../', name: 'Bad' }] }),
  ).toThrow();
});
