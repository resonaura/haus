/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it, vi } from 'vitest';
import { cameraLiveMedia } from '../../src/camera/live.js';

it('keeps the owner inside native transport and uses a header deadline for continuous media', async () => {
  const read = vi.fn(
    async () => new Response(new Uint8Array([0x47]), { headers: { 'Content-Type': 'video/mp2t' } }),
  );
  const signal = new AbortController().signal;
  const response = await cameraLiveMedia(
    new URL('haus-media://streams/camera.front/live.ts'),
    'native-owner',
    read,
    signal,
  );
  expect(read).toHaveBeenCalledWith(
    '/api/cameras/camera.front/live.ts?owner=native-owner',
    { signal },
    20000,
    true,
  );
  expect(response.headers.get('content-type')).toBe('video/mp2t');
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0x47]));
});

it.each([
  'haus-media://streams/camera.front/live.ts?owner=someone-else',
  'haus-media://streams/camera.front/live.ts#fragment',
  'haus-media://user:secret@streams/camera.front/live.ts',
  'https://streams/camera.front/live.ts',
  'haus-media://streams/camera.front/../private',
])('rejects caller-supplied credentials and alternate stream targets: %s', async (url) => {
  const read = vi.fn();
  await expect(cameraLiveMedia(new URL(url), 'native-owner', read)).rejects.toThrow(
    'Invalid live relay address.',
  );
  expect(read).not.toHaveBeenCalled();
});
