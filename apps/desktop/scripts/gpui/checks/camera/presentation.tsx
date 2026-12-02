/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { useCallback, useState } from 'react';
import sharp from 'sharp';
import { CameraVideo, CameraStill } from '@haus/ui/components';
import { HausUiProvider, Box } from '@haus/ui/primitives';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { pct, rgba, SolidMaterial } from '@haus/ui/ir';
import type { HostVideoFrame } from '@haus/ui/renderers';
import { GpuiWindow } from '../../../../src/gpui/window.js';

const output = process.argv[2] ?? '/tmp/haus-camera-presentation-p38';
await mkdir(output, { recursive: true });
const width = 640,
  height = 400;
const window = new GpuiWindow(
  { title: 'Haus · Media presentation fixture', width, height },
  () => undefined,
);
let opened = 0,
  closed = 0,
  blue = false,
  frames = 0,
  loaded = 0;
async function* source(signal: AbortSignal): AsyncIterable<HostVideoFrame> {
  opened++;
  const pixels = new Uint8Array(90 * 160 * 4);
  try {
    while (!signal.aborted) {
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = blue ? 0 : 255;
        pixels[i + 1] = 0;
        pixels[i + 2] = blue ? 255 : 0;
        pixels[i + 3] = 255;
      }
      yield { width: 90, height: 160, pixels, format: 'rgba', time: frames++ / 30 };
      await delay(33);
    }
  } finally {
    closed++;
  }
}
let change: ((fill: boolean) => void) | undefined;
let replace: (() => void) | undefined;
let showStill: (() => void) | undefined;
let loadedStills = 0;
function Fixture() {
  const [fill, setFill] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [still, setStill] = useState(false);
  showStill = () => {
    setFill(false);
    setStill(true);
  };
  const frameSource = useCallback((signal: AbortSignal) => source(signal), [generation]);
  change = setFill;
  replace = () => setGeneration((value) => value + 1);
  return (
    <Box
      style={{
        layout: { width: pct(100), height: pct(100) },
        material: new SolidMaterial(rgba(0, 0, 0, 1)),
      }}
    >
      {still ? (
        <CameraStill
          id="still"
          src={`data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"><rect width="90" height="160" fill="red"/></svg>').toString('base64')}`}
          onLoad={() => loadedStills++}
        />
      ) : (
        <CameraVideo
          id="picture"
          mode={generation % 2 ? 'recording' : 'live'}
          frameSource={frameSource}
          fill={fill}
          ambilight
          onLoadedData={() => loaded++}
        />
      )}
    </Box>
  );
}
window.mount(
  <HausUiProvider mode="dark" contentHost={GPUIX_CONTENT_HOST}>
    <Fixture />
  </HausUiProvider>,
);
async function capture(name: string) {
  const path = `${output}/${name}.png`;
  window.renderer.captureScreenshot(path);
  const { data, info } = await sharp(path)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const scale = info.width / width;
  const pixel = (x: number, y: number, channel = 0) =>
    data[(Math.floor(y * scale) * info.width + Math.floor(x * scale)) * info.channels + channel]!;
  const edge = () => {
    for (let x = 0; x < width / 2; x++) if (pixel(x, height / 2) > 245) return x;
    throw new Error('No sharp video frame was presented');
  };
  return { pixel, edge };
}
async function waitForPicture(check: () => boolean | Promise<boolean>, message: string) {
  const deadline = performance.now() + 3000;
  while (!(await check())) {
    assert(performance.now() < deadline, message);
    await delay(10);
  }
}
try {
  await delay(750);
  const initial = await capture('contain');
  assert(Math.abs(initial.edge() - 207.5) < 3, `Video was not centred: ${initial.edge()}`);
  // Inspect only the empty bar: every step away from the video must get darker immediately.
  const values = [202, 182, 142, 82, 12].map((x) => initial.pixel(x, height / 2));
  for (let i = 1; i < values.length; i++)
    assert(values[i - 1]! > values[i]! + 3, `Flat ambient band: ${values}`);
  assert(change && replace);
  change(true);
  await delay(330);
  // This deliberately tiny 90px source has a half-texel filtering fringe when enlarged to 640px.
  const filteredEdge = Math.ceil(width / 90 / 2) + 1;
  assert((await capture('cover')).edge() <= filteredEdge, 'Fill did not cover the viewport');
  const openedBefore = opened;
  change(false);
  await delay(55);
  const moving = (await capture('transition')).edge();
  await delay(300);
  const settled = (await capture('contained')).edge();
  assert(
    moving > 0 && moving < settled - 3,
    `Fill snapped instead of animating: ${moving} → ${settled}`,
  );
  assert.equal(opened, openedBefore, 'Changing Fill reopened the decoder');
  blue = true;
  let updated = await capture('blue');
  await waitForPicture(async () => {
    updated = await capture('blue');
    return updated.pixel(185, 200, 2) > 80 && updated.pixel(185, 200, 0) < 5;
  }, 'Ambilight did not follow the stream');
  assert(
    updated.pixel(185, 200, 2) > 80 && updated.pixel(185, 200, 0) < 5,
    'Ambilight did not follow the stream',
  );
  blue = false;
  change(true);
  await delay(330);
  blue = true;
  const previousLoaded = loaded;
  replace();
  await waitForPicture(
    () => loaded > previousLoaded,
    'Replacement did not present its first frame',
  );
  await delay(40);
  const handoff = await capture('handoff');
  const red = handoff.pixel(320, 200),
    blueChannel = handoff.pixel(320, 200, 2);
  assert(red > 10 && blueChannel > 10, `Source handoff did not crossfade: ${red}, ${blueChannel}`);
  assert(
    handoff.pixel(20, 200) + handoff.pixel(20, 200, 2) > 240,
    'Changing source replayed a zoom animation',
  );
  await delay(230);
  const complete = await capture('handoff-complete');
  assert(
    complete.pixel(320, 200) < 5 && complete.pixel(320, 200, 2) > 245,
    'Old frame remained after handoff',
  );
  assert(showStill);
  showStill();
  await delay(400);
  assert.equal(loadedStills, 1, 'Image intrinsic-size event was missing or repeated');
  const still = await capture('still');
  assert(Math.abs(still.edge() - 207.5) < 3);
  assert(
    still.pixel(202, 200) > still.pixel(182, 200) + 3,
    'Snapshot glow did not fade from its own edge',
  );
  console.log(
    `PASS native centred frame, immediate ambient falloff, dynamic colour, smooth Fill without decoder restart and no source-change zoom. ${output}`,
  );
} finally {
  await window.close();
}
await delay(50);
assert.equal(opened, closed, 'Native frame source leaked after unmount');
process.exit(0);
