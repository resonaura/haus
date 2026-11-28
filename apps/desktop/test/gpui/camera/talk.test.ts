/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { expect, it, vi } from 'vitest';
import { MediaRuntime } from '@haus/media/pipeline';
import { nativeTalkPort } from '../../../src/gpui/camera/talk.js';
import { GpuiCameraStreams } from '../../../src/gpui/camera/stream.js';

const capture = vi.hoisted(() => vi.fn());
vi.mock('@haus/media/audio', () => ({ captureMicrophone: capture }));

function fixture() {
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const viewer = {
    startTalk: vi.fn(() => ready),
    writeTalk: vi.fn(),
    stopTalk: vi.fn(),
    clear: vi.fn(),
  };
  capture.mockImplementation(async function* (
    _runtime: MediaRuntime,
    options: { signal: AbortSignal; onLevel: (level: number) => void },
  ) {
    options.onLevel(0.5);
    yield new Uint8Array([1, 2, 3]);
    await new Promise<void>((resolve) =>
      options.signal.addEventListener('abort', () => resolve(), { once: true }),
    );
  });
  const signal = new AbortController();
  const port = nativeTalkPort(
    new MediaRuntime(),
    () => viewer,
    'camera.fixture',
    () => true,
  );
  return { viewer, finish, signal, port };
}

it('uploads the header before waiting for acceptance, exposes a meter and releases capture on cancel', async () => {
  const { viewer, finish, signal, port } = fixture();
  let opened = false;
  const opening = port.open(signal.signal).then((session) => {
    opened = true;
    return session;
  });
  await vi.waitFor(() => expect(viewer.writeTalk).toHaveBeenCalledWith(new Uint8Array([1, 2, 3])));
  expect(opened).toBe(false);
  finish();
  const session = await opening;
  expect(session.level()).toBe(0.5);
  signal.abort();
  await session.closed;
  expect(viewer.stopTalk).toHaveBeenCalled();
  expect(viewer.clear).toHaveBeenCalledOnce();
});

it('surfaces capture failure and closes its transport instead of remaining in connecting', async () => {
  const { viewer, port, signal } = fixture();
  capture.mockImplementation(() => ({
    [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error('Permission denied.')) }),
  }));
  // A rejected handshake and capture both unwind; no retry can open a second microphone.
  viewer.startTalk.mockRejectedValue(new Error('Camera busy.'));
  viewer.stopTalk.mockImplementation(() => undefined);
  await expect(port.open(signal.signal)).rejects.toThrow(/Camera busy|Permission denied/);
  expect(viewer.clear).toHaveBeenCalledOnce();
});

it('never captures from an inactive window', async () => {
  capture.mockClear();
  const create = vi.fn();
  await expect(
    nativeTalkPort(new MediaRuntime(), create, 'camera.fixture', () => false).open(
      new AbortController().signal,
    ),
  ).rejects.toThrow('Activate');
  expect(create).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
});

it.skipIf(!['darwin', 'linux'].includes(process.platform))(
  'closing the media owner stops and awaits its microphone session',
  async () => {
    const { viewer, finish } = fixture();
    finish();
    const streams = new GpuiCameraStreams(new MediaRuntime(), () => ({
      ...viewer,
      async request() {
        throw new Error('Unexpected fixture request.');
      },
      async media() {
        throw new Error('Unexpected fixture media.');
      },
    }));
    streams.setWindowActive(() => true);
    const port = streams.talk('fixture', 'camera.fixture');
    expect(port).toBeDefined();
    if (!port) throw new Error('Talk fixture port unavailable.');
    const session = await port.open(new AbortController().signal);
    await streams.close();
    await session.closed;
    expect(viewer.clear).toHaveBeenCalledOnce();
    expect(viewer.stopTalk).toHaveBeenCalled();
  },
);
