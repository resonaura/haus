/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { App, InProcessBackend, liveRendererAsTest } from '@kgx/react/automation';
import { createDemoSnapshot } from '@haus/ha/view/demo/snapshot';
import { defaults } from '@haus/ha/view/preferences';
import { MediaRuntime } from '@haus/media/pipeline';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { TouchBarController } from '@kgx/touchbar';
import { TouchBarProvider } from '@kgx/touchbar/react';
import { KgxUiProvider } from '@kgx/ui';
import { useEffect, useState } from 'react';
import sharp from 'sharp';
import { GpuiCameraModal } from '../../src/gpui/camera/modal.js';
import { HostCameraStreams } from '@haus/host/camera/streams';
import { GpuiWindow } from '../../src/gpui/window.js';
import { camera, makeCameraVideo, openCameraFixture } from './fixture.js';

const [given, output] = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
const input = given ?? (await makeCameraVideo());
const directory = resolve(output ?? '/tmp/haus-camera-modal-check');
await mkdir(directory, { recursive: true });
const native = process.argv.includes('--native');
const staticHome = process.argv.includes('--static-home');
const fixture = await openCameraFixture(resolve(input), { native });
const closed = Promise.withResolvers<number>();
const window = new GpuiWindow(
  { title: 'Haus · Camera modal fixture', width: 900, height: 620 },
  closed.resolve,
);
let presentedFrames = 0;
let decodedSize: readonly number[] = [];
const frameTimes: number[] = [];
const uploadTimes: number[] = [];
class MeasuredStreams extends HostCameraStreams {
  override async *open(...args: Parameters<HostCameraStreams['open']>) {
    for await (const frame of super.open(...args)) {
      decodedSize = [frame.width, frame.height];
      const offeredAt = performance.now();
      yield frame;
      presentedFrames++;
      frameTimes.push(performance.now());
      uploadTimes.push(performance.now() - offeredAt);
    }
  }
}
const streams = new MeasuredStreams(new MediaRuntime(), fixture.viewer);
const touchBar = new TouchBarController();
const snapshot = createDemoSnapshot();
snapshot.states.push({
  entity_id: camera,
  state: 'idle',
  attributes: { friendly_name: 'Fixture camera' },
  last_changed: '',
});
const preferences = defaults;
let updates = 0;

function Fixture() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (staticHome) return;
    const timer = setInterval(() => setRevision((value) => value + 1), 140);
    return () => clearInterval(timer);
  }, []);
  updates = revision;
  return (
    <GpuiCameraModal
      cameraId={camera}
      allAccessories={[]}
      snapshot={{ ...snapshot }}
      preferences={preferences}
      streaming={{ hub: fixture.url, streams }}
      disabled={false}
      onControl={() => {
        throw new Error('Unexpected fixture device command.');
      }}
      onClose={() => void window.close()}
    />
  );
}

window.mount(
  <KgxUiProvider
    contentHost={HAUS_CONTENT_HOST}
    mode="dark"
    reducedTransparency={process.argv.includes('--reduced-transparency')}
  >
    <TouchBarProvider port={touchBar}>
      <Fixture />
    </TouchBarProvider>
  </KgxUiProvider>,
  async () => {
    touchBar.close();
    await streams.close();
    await fixture.close();
  },
);

async function measure(): Promise<number> {
  const first = presentedFrames;
  const started = performance.now();
  await delay(2000);
  return ((presentedFrames - first) * 1000) / (performance.now() - started);
}

/**
 * Checks that an effect leaves the stream its frames: 24 a second, or nearly all that the machine
 * shows without the effect. The speed of a shared machine changes by the minute, so a rate that
 * is too low is compared with one measured right beside it. An effect that costs frames fails
 * every time.
 */
async function keepsFrames(
  name: string,
  plain: number,
  leave: () => Promise<void>,
  enter: () => Promise<void>,
): Promise<number> {
  let without = plain;
  for (let attempt = 1; ; attempt++) {
    const rate = await measure();
    if (rate >= Math.min(24, without * 0.95)) return rate;
    assert(
      attempt < 4,
      `${name} slowed the stream from ${without.toFixed(1)} to ${rate.toFixed(1)} fps.`,
    );
    await leave();
    without = await measure();
    await enter();
  }
}

let exit = 0;
try {
  const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
  await app.getByTestId(`stream-${camera}`).waitFor({ timeoutMs: 5000 });
  const deadline = performance.now() + 12_000;
  while (presentedFrames === 0) {
    assert(performance.now() < deadline, 'Camera did not start while the Home snapshot updated.');
    await delay(50);
  }
  await delay(native ? 2500 : 170);
  const firstUpdate = updates;
  // A shared machine can hold up one window; a fault of our own comes back in every one.
  let frameRate = 0,
    firstFrame = 0;
  for (let attempt = 0; attempt < 4 && frameRate < 15; attempt++) {
    const started = performance.now();
    firstFrame = presentedFrames;
    await delay(native ? 6000 : 1500);
    frameRate = ((presentedFrames - firstFrame) * 1000) / (performance.now() - started);
    console.log(
      `Camera modal uploaded ${frameRate.toFixed(1)} frames per second during Home updates.`,
    );
  }
  assert(
    frameRate >= 15,
    `Native playback fell to ${frameRate.toFixed(1)} frame uploads per second.`,
  );
  if (native)
    assert.deepEqual(decodedSize, [1280, 720], 'The native stream lost source resolution.');
  if (native) {
    assert(
      frameRate >= 24 && frameRate <= 36,
      `The 30 fps source drifted to ${frameRate.toFixed(1)} uploads/s.`,
    );
    const times = frameTimes.slice(firstFrame);
    const gaps = times
      .slice(1)
      .map((time, index) => time - times[index])
      .sort((a, b) => a - b);
    const uploads = uploadTimes.slice(firstFrame).sort((a, b) => a - b);
    const p95 = Math.floor(gaps.length * 0.95);
    assert(gaps[p95] < 80, `Steady frame delivery stalled: p95 ${gaps[p95].toFixed(1)} ms.`);
    console.log(
      `Steady camera: gap p50=${gaps[Math.floor(gaps.length / 2)]?.toFixed(1)}ms p95=${gaps[p95]?.toFixed(1)}ms max=${gaps.at(-1)?.toFixed(1)}ms; upload p95=${uploads[Math.floor(uploads.length * 0.95)]?.toFixed(1)}ms.`,
    );
  }
  assert(
    touchBar.dispatch('settings', touchBar.getSnapshot().revision),
    'Touch Bar camera settings action was unavailable',
  );
  await app.getByText('Camera settings').waitFor({ timeoutMs: 3000 });
  await delay(300);
  const closeSettings = async () => {
    await app.getByTestId('camera-settings-toggle').click();
    await delay(500);
  };
  const openSettings = async () => {
    await app.getByTestId('camera-settings-toggle').click();
    await app.getByText('Camera settings').waitFor({ timeoutMs: 3000 });
    await delay(300);
  };
  const toggleFill = async () => {
    await app.getByTestId('camera-fill-toggle').click();
    await delay(330);
  };
  const panelRate = await keepsFrames('Backdrop blur', frameRate, closeSettings, openSettings);
  console.log(`Camera with settings backdrop: ${panelRate.toFixed(1)} frames/s.`);
  window.renderer.captureScreenshot(join(directory, 'modal-settings.png'));
  await toggleFill();
  const ambientRate = await keepsFrames(
    'Ambilight with settings',
    frameRate,
    async () => {
      await toggleFill();
      await closeSettings();
    },
    async () => {
      await openSettings();
      await toggleFill();
    },
  );
  console.log(
    `Contained camera with dynamic ambilight and settings backdrop: ${ambientRate.toFixed(1)} frames/s.`,
  );
  window.renderer.captureScreenshot(join(directory, 'modal-contained.png'));
  await app.getByTestId('camera-settings-toggle').click();
  await delay(180);
  const frames = new Set<string>();
  for (let index = 0; index < 3; index++) {
    const path = join(directory, `modal-${index}.png`);
    window.renderer.captureScreenshot(path);
    const screenshot = sharp(path);
    const { width, height } = await screenshot.metadata();
    const region = await screenshot
      .extract({
        left: Math.floor(width * 0.22),
        top: Math.floor(height * 0.32),
        width: Math.floor(width * 0.56),
        height: Math.floor(height * 0.32),
      })
      .removeAlpha()
      .raw()
      .toBuffer();
    assert(
      region.some((value) => value > 180),
      'The live image disappeared while the modal remained open.',
    );
    frames.add(createHash('sha256').update(region).digest('hex'));
    const next = presentedFrames + 3;
    const deadline = performance.now() + 5000;
    await delay(110);
    while (presentedFrames < next) {
      assert(performance.now() < deadline, 'The stream stopped while the modal remained open.');
      await delay(20);
    }
  }
  if (!staticHome)
    assert(updates - firstUpdate >= 4, 'The fixture did not update Home during playback.');
  assert.equal(frames.size, 3, 'One or more of the three captured frames stopped advancing.');
  assert.equal(fixture.activeLeasesTaken(), 1, 'Refreshing Home reopened the camera stream.');
  await window.close();
  assert.equal(await closed.promise, 0);
  assert(fixture.verified(), 'Closing the modal did not release the camera lease.');
  console.log(
    `Camera modal painted ${frames.size} changing frames with one lease. Captures at ${directory}.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  exit = 1;
} finally {
  await window.close();
  process.exit(exit);
}
