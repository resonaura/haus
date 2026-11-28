/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { afterEach, expect, it, vi } from 'vitest';
import { openBrowserTalk } from '@haus/ui/web';

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const input = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn(async () => input);
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const recorders: Recorder[] = [];
  class Recorder {
    static isTypeSupported = () => true;
    state = 'inactive';
    ondataavailable?: (event: { data: Blob }) => void;
    onerror?: () => void;
    constructor() {
      recorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
    }
    emit(bytes = 12) {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) });
    }
  }
  class Audio {
    destination = {};
    createMediaStreamSource() {
      return { connect: () => undefined };
    }
    createAnalyser() {
      return {
        fftSize: 256,
        connect: () => undefined,
        getByteTimeDomainData: (values: Uint8Array) => values.fill(140),
      };
    }
    createGain() {
      return { gain: { value: 1 }, connect: () => undefined };
    }
    async resume() {}
    async close() {}
  }
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('AudioContext', Audio);
  const transport = {
    start: vi.fn(async () => undefined),
    write: vi.fn(async (_bytes: Uint8Array) => undefined),
    stop: vi.fn(async () => undefined),
  };
  return { track, input, getUserMedia, window, document, recorders, transport };
}

it('uploads Opus chunks, meters audio and closes capture when the browser loses focus', async () => {
  const { transport, recorders, track, window } = fixture();
  const abort = new AbortController(),
    session = await openBrowserTalk(transport, abort.signal);
  expect(transport.start).toHaveBeenCalledOnce();
  expect(session.level()).toBeGreaterThan(0);
  recorders[0].emit();
  await vi.waitFor(() => expect(transport.write).toHaveBeenCalledOnce());
  window.dispatchEvent(new Event('blur'));
  await session.closed;
  expect(track.stop).toHaveBeenCalledOnce();
  expect(recorders[0].state).toBe('inactive');
  abort.abort();
  expect(transport.stop).toHaveBeenCalledOnce();
});

it('releases a late permission grant after cancellation without starting an upload', async () => {
  const { input, getUserMedia, transport, track } = fixture();
  let resolve!: (value: typeof input) => void;
  const pending = new Promise<typeof input>((ready) => {
    resolve = ready;
  });
  getUserMedia.mockReturnValue(pending);
  const abort = new AbortController(),
    opening = openBrowserTalk(transport, abort.signal);
  abort.abort(new Error('Cancelled.'));
  resolve(input);
  await expect(opening).rejects.toThrow('Cancelled');
  expect(track.stop).toHaveBeenCalledOnce();
  expect(transport.start).not.toHaveBeenCalled();
});

it('fails visibly and stops capture on upload failure or excessive queued audio', async () => {
  const { transport, recorders, track } = fixture();
  transport.write.mockRejectedValueOnce(new Error('Connection lost.'));
  const session = await openBrowserTalk(transport, new AbortController().signal);
  const failure = expect(session.closed).rejects.toThrow('Connection lost');
  recorders[0].emit();
  await failure;
  expect(track.stop).toHaveBeenCalledOnce();
  const next = fixture();
  const second = await openBrowserTalk(next.transport, new AbortController().signal);
  const overflow = expect(second.closed).rejects.toThrow('too slow');
  next.recorders[0].emit(256001);
  await overflow;
  expect(next.track.stop).toHaveBeenCalledOnce();
  expect(next.transport.write).not.toHaveBeenCalled();
});
