/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { createTestRoot } from '@kgx/react/testing';
import type { CameraEvent } from '@haus/core/transport';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/core/preferences';
import { MediaRuntime, type VideoFrame } from '@haus/media/pipeline';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { KgxUiProvider } from '@kgx/ui';
import { createCameraClientApi } from '@haus/client/camera';
import { GpuiCameraModal } from '../../../src/gpui/camera/modal.js';
import { HostCameraStreams } from '@haus/host/camera/streams';

const camera = 'camera.playback_fixture';
const first = '00000000-0000-0000-0000-000000000001',
  second = '00000000-0000-0000-0000-000000000002';
const events: CameraEvent[] = [first, second].map((id, index) => ({
  id,
  cameraId: camera,
  status: 'ready',
  startAt: Date.now() - 10000 + index * 2000,
  endAt: Date.now() - 8000 + index * 2000,
  duration: index ? 6 : 1.2,
  kinds: ['person'],
  bytes: 1,
}));
const uri =
  'data:image/svg+xml;base64,' +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="172" height="74"><rect width="172" height="74" fill="#448899"/></svg>',
  ).toString('base64');
let active = 0,
  presented = 0;
const opened: { id: string; start: number }[] = [];
async function* frames(signal: AbortSignal, start = 0, end = Infinity): AsyncGenerator<VideoFrame> {
  active++;
  try {
    for (let time = start; time < end; time += 0.05) {
      signal.throwIfAborted();
      yield {
        width: 8,
        height: 8,
        format: 'bgra',
        pixels: new Uint8Array(8 * 8 * 4).fill(220),
        time,
      };
      presented++;
      await delay(50, undefined, { signal });
    }
  } finally {
    active--;
  }
}
/** The camera answers when the check says so, and not before it has seen the wait for it. */
const answered = Promise.withResolvers<void>();
class Streams extends HostCameraStreams {
  override hold() {
    return () => {};
  }
  override async *open(_hub: string, _id: string, signal: AbortSignal) {
    await answered.promise;
    yield* frames(signal);
  }
  override openRecording(
    _hub: string,
    id: string,
    signal: AbortSignal,
    options?: { startSeconds?: number },
  ) {
    const start = options?.startSeconds ?? 0;
    opened.push({ id, start });
    return frames(signal, start, events.find((event) => event.id === id)?.duration);
  }
  override async thumbnail() {
    return uri;
  }
}
const streams = new Streams(new MediaRuntime(), () => {
  throw new Error('Unexpected network playback.');
});
const cameraApi = createCameraClientApi(
  () => ({
    async request(request) {
      if (
        typeof request !== 'object' ||
        request === null ||
        !('path' in request) ||
        typeof request.path !== 'string'
      )
        throw new Error('Invalid fixture request.');
      if (request.path === '/api/availability') return { installed: true, state: 'started' };
      if (request.path === '/api/cameras') return { cameras: [{ id: camera, enabled: true }] };
      if (request.path.startsWith('/api/events?')) return { events };
      if (request.path.startsWith('/api/events/calendar?')) return { days: [] };
      throw new Error('Unexpected fixture API request.');
    },
    async media() {
      throw new Error('Unexpected fixture media request.');
    },
    clear() {},
  }),
  'fixture',
);
const snapshot = createDemoSnapshot();
snapshot.states.push({
  entity_id: camera,
  state: 'idle',
  attributes: { friendly_name: 'Playback fixture' },
  last_changed: '',
});
const { renderer, render, unmount } = createTestRoot({ width: 1000, height: 760 });
const pump = () => {
  renderer.dispatchNativeEvents();
  renderer.flush();
  renderer.clockFastForward(20);
  renderer.flush();
};
async function until(check: () => boolean, message: string, turn = pump) {
  const deadline = performance.now() + 15_000;
  while (!check()) {
    assert(performance.now() < deadline, message);
    await delay(20);
    turn();
  }
}
function click(id: string) {
  const node = renderer.findByTestId(id);
  assert(node, `Missing ${id}`);
  const box = renderer.getElementBounds(node.id);
  assert(box && box.width > 0 && box.height > 0, `Invisible ${id}`);
  renderer.nativeSimulateClick(box.x + box.width / 2, box.y + box.height / 2, 0);
  pump();
}
try {
  render(
    createElement(KgxUiProvider, {
      contentHost: HAUS_CONTENT_HOST,
      mode: 'dark',
      children: createElement(GpuiCameraModal, {
        cameraId: camera,
        snapshot,
        preferences: defaults,
        allAccessories: [],
        disabled: false,
        fetchSnapshot: async () => uri,
        streaming: { hub: 'fixture', streams },
        cameraApi,
        onControl: () => {
          throw new Error('Unexpected device action.');
        },
        onClose: () => undefined,
      }),
    }),
  );
  pump();
  await until(
    () => Boolean(renderer.findByTestId('camera-stage-snapshot')),
    'Connecting did not retain a snapshot.',
  );
  assert(renderer.getAllText().includes('Connecting to your camera…'));
  answered.resolve();
  await until(() => presented > 2, 'Live playback did not begin.');
  click('camera-view-events');
  await until(
    () => Boolean(renderer.findByTestId(`camera-event-${first}`)),
    'Recordings did not load.',
  );
  click(`camera-event-${first}`);
  await until(() => opened.length === 1 && presented > 6, 'Recording did not start.');
  assert(
    renderer.findByTestId('camera-history-filmstrip'),
    'Selecting a recording must reveal its shared timeline.',
  );
  click('camera-toolbar-play');
  await until(() => active === 0, 'Pause did not release decoding.');
  const paused = presented;
  await delay(180);
  pump();
  assert.equal(presented, paused, 'Paused playback advanced.');
  click('camera-toolbar-play');
  await until(() => opened.length >= 2, 'Resume did not reopen recording.');
  assert(opened[1].start >= 0.1, 'Resume lost the last presented frame time.');
  await until(
    () => opened.some((entry) => entry.id === second),
    'The next recording did not start automatically.',
  );
  await until(
    () =>
      Boolean(renderer.findByTestId(`recording-${second}`)) &&
      !renderer.getAllText().includes('Preparing your recording…'),
    'The next recording did not present its first frame.',
  );
  const strip = renderer.findByTestId('camera-history-filmstrip');
  assert(strip);
  const box = renderer.getElementBounds(strip.id);
  assert(box);
  click('camera-toolbar-play');
  await until(() => active === 0, 'The recording did not pause before a paused seek.');
  const previous = opened.length;
  renderer.nativeSimulateScrollWheel(box.x + box.width / 2, box.y + 24, -35, 0);
  pump();
  await until(
    () => opened.length > previous && opened.at(-1)?.start !== 0,
    'Timeline scrubbing did not seek.',
  );
  await until(() => active === 0, 'A paused seek left continuous decoding active.');
  assert(renderer.getAllText().every((text) => !text.includes('Preparing your recording…')));
  click('camera-back-live');
  await until(
    () => Boolean(renderer.findByTestId(`stream-${camera}`)),
    'Back to live did not restore video.',
  );
  assert.equal(opened.at(-1)?.id, second);
  console.log(
    'Shared native timeline: selection, pause retention, timestamp resume, auto-next, paused seek preview and back-to-live passed.',
  );
} finally {
  answered.resolve();
  unmount();
  // The renderer is gone by now: drawing would fail, and hide why the check did.
  await until(
    () => active === 0,
    'Closing the modal left a decoder active.',
    () => undefined,
  );
  await streams.close();
  cameraApi.clear();
}
