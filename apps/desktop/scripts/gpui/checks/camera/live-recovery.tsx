/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createElement } from 'react';
import { createTestRoot } from '@gpuix/react/testing';
import { defaults } from '@haus/core/preferences';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { MediaRuntime, type VideoFrame } from '@haus/media/pipeline';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { HausUiProvider } from '@haus/ui/primitives';
import { GpuiCameraModal } from '../../../../src/gpui/camera/modal.js';
import { GpuiCameraStreams } from '../../../../src/gpui/camera/stream.js';

const camera = 'camera.live_recovery_fixture';
let opens = 0;
let presented = 0;
let emitStatus: ((state: 'playing' | 'reconnecting') => void) | undefined;

class RecoveryStreams extends GpuiCameraStreams {
  override async *open(
    _hub: string,
    _id: string,
    signal: AbortSignal,
    onStatus?: (state: 'playing' | 'reconnecting') => void,
  ): AsyncGenerator<VideoFrame, void> {
    opens++;
    emitStatus = onStatus;
    const pixels = new Uint8Array(16 * 16 * 4).fill(210);
    let step = 0;
    while (!signal.aborted) {
      if (step === 3) {
        onStatus?.('reconnecting');
        await delay(120, undefined, { signal });
        onStatus?.('playing');
      }
      yield { width: 16, height: 16, format: 'bgra', pixels, time: step++ * 0.05 };
      presented++;
      await delay(30, undefined, { signal });
    }
  }
}

const streams = new RecoveryStreams(new MediaRuntime(), () => ({
  request: async () => ({ warm: true, streamPath: `/api/cameras/${camera}/live/index.m3u8` }),
  media: async () => new Response(null, { status: 404 }),
  clear: () => undefined,
}));

const snapshotFor = (state: string) => {
  const base = createDemoSnapshot();
  return {
    ...base,
    states: [
      ...base.states,
      {
        entity_id: camera,
        state,
        attributes: { friendly_name: 'Recovery fixture' },
        last_changed: '',
      },
    ],
  };
};

const { renderer, render, unmount } = createTestRoot({ width: 900, height: 640 });
const pump = () => {
  renderer.dispatchNativeEvents();
  renderer.flush();
  renderer.clockFastForward(20);
  renderer.flush();
};
async function until(check: () => boolean, message: string) {
  const deadline = performance.now() + 5000;
  while (!check()) {
    assert(performance.now() < deadline, message);
    await delay(20);
    pump();
  }
}

const mountWithState = (state: string) => {
  render(
    createElement(HausUiProvider, {
      contentHost: GPUIX_CONTENT_HOST,
      mode: 'dark',
      children: createElement(GpuiCameraModal, {
        cameraId: camera,
        snapshot: snapshotFor(state),
        preferences: defaults,
        allAccessories: [],
        disabled: false,
        streaming: { hub: 'fixture', streams },
        onControl: () => undefined,
        onClose: () => undefined,
      }),
    }),
  );
  pump();
};

try {
  mountWithState('idle');
  await until(
    () => presented >= 2 && !renderer.getAllText().includes('Connecting to your camera…'),
    'Initial live playback did not start.',
  );
  await until(
    () => renderer.getAllText().includes('Connecting to your camera…'),
    'Reconnecting status did not show loading state.',
  );
  await until(
    () => presented >= 5 && !renderer.getAllText().includes('Connecting to your camera…'),
    'Modal remained stuck in reconnecting state after frames resumed.',
  );
  assert(emitStatus, 'Expected status callback');
  const opensBeforeWobble = opens;
  mountWithState('unavailable');
  await delay(150);
  pump();
  assert(
    Boolean(renderer.findByTestId(`stream-${camera}`)),
    'Brief entity unavailable wobble tore down the live stream.',
  );
  mountWithState('idle');
  await delay(100);
  pump();
  assert.equal(opens, opensBeforeWobble, 'Entity availability wobble reopened the decoder.');
  console.log('PASS GPUIX camera modal live reconnect recovery and availability wobble grace.');
} finally {
  unmount();
  await streams.close();
}
