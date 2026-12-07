/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { upgradeCameraStreams, type CameraStreamUpgrade } from '@haus/media/stream';
import { gate } from './stream-fixture.js';

function owner(lifecycleVersion?: number) {
  return { lifecycleVersion, stopping: false, close: vi.fn(() => Promise.resolve()) };
}

it('keeps the current generation without touching playback when UI code remounts', async () => {
  const current = owner(1),
    create = vi.fn(() => owner(1));
  expect(await upgradeCameraStreams(current, 1, create, {})).toBe(current);
  expect(current.close).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it('replaces a stopped current generation only after its failed releases are confirmed', async () => {
  const previous = owner(1),
    replacement = owner(1),
    create = vi.fn(() => replacement);
  const state: CameraStreamUpgrade<typeof previous> = {};
  previous.stopping = true;
  previous.close.mockRejectedValueOnce(new Error('unconfirmed release'));
  await expect(upgradeCameraStreams(previous, 1, create, state)).rejects.toThrow(
    'unconfirmed release',
  );
  expect(create).not.toHaveBeenCalled();
  expect(await upgradeCameraStreams(previous, 1, create, state)).toBe(replacement);
  expect(previous.close).toHaveBeenCalledTimes(2);
});

it.each([undefined, 3])(
  'preserves an unverified or newer owner instead of discarding it',
  async (version) => {
    const previous = owner(version),
      create = vi.fn(() => owner(2));
    const state: CameraStreamUpgrade<ReturnType<typeof owner>> = {};
    await expect(upgradeCameraStreams(previous, 2, create, state)).rejects.toThrow('Restart Haus');
    expect(previous.close).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(state.replacement).toBeUndefined();
  },
);

it('shares one replacement and waits for verified shutdown before allocating it', async () => {
  const barrier = gate(),
    previous = owner(1),
    replacement = owner(2);
  previous.close.mockImplementation(() => barrier.promise);
  const create = vi.fn(() => replacement),
    state: CameraStreamUpgrade<typeof previous> = {};
  const first = upgradeCameraStreams(previous, 2, create, state);
  const second = upgradeCameraStreams(previous, 2, create, state);
  expect(first).toBe(second);
  expect(create).not.toHaveBeenCalled();
  expect(previous.close).toHaveBeenCalledOnce();
  barrier.resolve();
  expect(await first).toBe(replacement);
  expect(await second).toBe(replacement);
  expect(create).toHaveBeenCalledOnce();
});

it('retries failed shutdown with the previous owner and never creates a second owner early', async () => {
  const previous = owner(1),
    create = vi.fn(() => owner(2));
  previous.close.mockRejectedValueOnce(new Error('unconfirmed release'));
  const state: CameraStreamUpgrade<typeof previous> = {};
  await expect(upgradeCameraStreams(previous, 2, create, state)).rejects.toThrow(
    'unconfirmed release',
  );
  expect(create).not.toHaveBeenCalled();
  await upgradeCameraStreams(previous, 2, create, state);
  expect(previous.close).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledOnce();
});
