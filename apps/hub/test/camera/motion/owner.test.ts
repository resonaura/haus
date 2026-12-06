/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { RecordingOwner } from '../../../src/events/owner.js';
import { CameraActivity } from '../../../src/camera/control/activity.js';

it('captures native motion while remote Assist never finishes, without replaying held sensors', async () => {
  vi.useFakeTimers();
  let active = false;
  const capture = vi.fn(
    async (_id: string, _kind: string, _source: string, _at: number) => undefined,
  );
  const activity = new CameraActivity({
    recorder: { trigger: capture },
    motion: { status: () => ({ state: 'off' }) },
  });
  const owner = new RecordingOwner(
    { initialize: async () => undefined, sync: () => undefined, buffers: new Map() },
    { sync: () => undefined, tick: async () => undefined },
    {
      initialize: async () => undefined,
      sync: () => undefined,
      tick: () => new Promise<void>(() => {}),
    },
    activity,
    { apply: () => false },
    { overrides: async () => ({}), observeAvailability: async () => undefined },
    () => [
      {
        id: 'camera.outdoor_camera',
        enabled: true,
        available: true,
        independentSource: true,
        motionDetection: { enabled: false, mode: 'motion' },
        sensors: [{ id: 'native-motion', kind: 'motion', active }],
      },
    ],
  );
  try {
    await owner.onApplicationBootstrap();
    active = true;
    await vi.advanceTimersByTimeAsync(4000);
    expect(capture).toHaveBeenCalledOnce();
    expect(capture.mock.calls[0]?.[0]).toBe('camera.outdoor_camera');
    expect(activity.status('camera.outdoor_camera').source).toBe('native');
    await vi.advanceTimersByTimeAsync(8000);
    expect(capture).toHaveBeenCalledOnce();
  } finally {
    owner.onModuleDestroy();
    vi.useRealTimers();
  }
});
