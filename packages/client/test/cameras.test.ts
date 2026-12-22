/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cameraLivePath,
  cameraRecordingPath,
  createPlayerCameraStreams,
  type CameraStreamSource,
} from '../src/session/cameras.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function hub(answer: () => unknown = () => ({ warm: true })) {
  const heard: { path: string; owner: unknown; active: unknown }[] = [];
  const source: CameraStreamSource = {
    api: async (path, { body }) => {
      heard.push({ path, owner: body.owner, active: body.active });
      return answer();
    },
    image: async (path) => `data:${path}`,
  };
  return { heard, streams: createPlayerCameraStreams(source) };
}

describe('cameras for the player of the system', () => {
  it('streams while somebody looks, says so again before the hub forgets, then lets go', async () => {
    const { heard, streams } = hub();
    const stop = streams.hold('hub', 'camera.porch', new AbortController().signal);
    const view = new AbortController();
    await streams.whenLive('camera.porch', view.signal);
    expect(heard).toEqual([
      { path: '/api/cameras/camera.porch/warm', owner: expect.any(String), active: true },
    ]);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(heard.map(({ active }) => active)).toEqual([true, true]);
    expect(new Set(heard.map(({ owner }) => owner)).size).toBe(1);

    view.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.at(-1)?.active).toBe(true);
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.at(-1)?.active).toBe(false);
    const told = heard.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(heard).toHaveLength(told);
  });

  it('does not send a player after a camera that the hub could not start', async () => {
    const { streams } = hub(() => ({ warm: false, reason: 'camera_busy' }));
    await expect(streams.whenLive('camera.porch', new AbortController().signal)).rejects.toThrow(
      'could not be warmed',
    );
  });

  it('lets go of every camera when the app leaves the screen', async () => {
    const { heard, streams } = hub();
    const { signal } = new AbortController();
    streams.hold('hub', 'camera.porch', signal);
    streams.hold('hub', 'camera.gate', signal);
    await vi.advanceTimersByTimeAsync(0);
    streams.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.filter(({ active }) => active === false).map(({ path }) => path)).toEqual([
      '/api/cameras/camera.porch/warm',
      '/api/cameras/camera.gate/warm',
    ]);
  });

  it('knows the addresses of a camera, a recording and its picture', async () => {
    const { streams } = hub();
    expect(cameraLivePath('camera.porch')).toBe('/api/cameras/camera.porch/live/index.m3u8');
    expect(cameraRecordingPath('a b', true)).toBe('/api/events/a%20b/video?format=1&original=1');
    expect(await streams.thumbnail('hub', 'e1', new AbortController().signal)).toBe(
      'data:/api/events/e1/thumbnail',
    );
  });
});
