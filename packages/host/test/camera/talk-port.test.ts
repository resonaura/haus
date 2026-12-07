/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { expect, it, vi } from 'vitest';
import { captureMicrophone } from '@haus/media/audio';
import { MediaRuntime } from '@haus/media/pipeline';
import { nativeTalkPort } from '../../src/camera/talk-port.js';
import { gate } from './stream-fixture.js';

vi.mock('@haus/media/audio', () => ({ captureMicrophone: vi.fn() }));

it('waits for capture/upload cleanup before rejecting a failed talkback open', async () => {
  const capturing = gate(),
    cleaning = gate(),
    cleaned = gate();
  const failure = new Error('fixture Hub rejected talkback');
  let rejectReady: (error: Error) => void = () => {
    throw new Error('Ready was not initialized');
  };
  const ready = new Promise<void>((_resolve, reject) => {
    rejectReady = reject;
  });
  vi.mocked(captureMicrophone).mockImplementation(async function* (_runtime, { signal }) {
    try {
      capturing.resolve();
      yield Buffer.from('fixture audio');
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', () => resolve(), { once: true });
      });
    } finally {
      cleaning.resolve();
      await cleaned.promise;
    }
  });
  const clear = vi.fn(),
    stopTalk = vi.fn();
  const port = nativeTalkPort(
    new MediaRuntime(),
    () => ({
      clear,
      startTalk: () => ready,
      writeTalk: async () => undefined,
      stopTalk,
    }),
    'camera.fixture',
    () => true,
  );
  let rejected = false;
  const opening = port.open(new AbortController().signal).catch((error: unknown) => {
    rejected = true;
    throw error;
  });
  const result = expect(opening).rejects.toBe(failure);
  try {
    await capturing.promise;
    rejectReady(failure);
    await cleaning.promise;
    expect(stopTalk).toHaveBeenCalled();
    expect(rejected).toBe(false);
    expect(clear).not.toHaveBeenCalled();
  } finally {
    cleaned.resolve();
    await result;
  }
  expect(clear).toHaveBeenCalledOnce();
});
