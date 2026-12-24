/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { App, InProcessBackend, liveRendererAsTest } from '@kgx/react/automation';
import { MediaRuntime } from '@haus/media/pipeline';
import { CompactDashboard, sidebarWidths, type HomeRoute } from '@haus/ui/components';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { KgxUiProvider, Text } from '@kgx/ui';
import { useState } from 'react';
import { CameraSection } from '@haus/client/camera';
import { ClientShell } from '@haus/client/home';
import { HostCameraStreams } from '@haus/host/camera/streams';
import { GpuiWindow } from '../../src/gpui/window.js';
import { captureMovingFrames } from './capture.js';
import { closeMacFixtureWindow } from './close.js';
import { camera, makeCameraVideo, openCameraFixture } from './fixture.js';

const [given, output] = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
const input = given ?? (await makeCameraVideo());
const directory = resolve(output ?? '/tmp/haus-camera-reopen-check');
await mkdir(directory, { recursive: true });
const fixture = await openCameraFixture(resolve(input), { holdFirstRelease: true });
const title = 'Haus · Camera reopening';
const closed = Promise.withResolvers<number>();
const window = new GpuiWindow(
  {
    title,
    width: 720,
    height: 620,
    focus: false,
    windowBackground: process.platform === 'darwin' ? 'transparent' : 'opaque',
  },
  closed.resolve,
);
const streams = new HostCameraStreams(new MediaRuntime(), fixture.viewer);

function CameraFixture() {
  const [route, setRoute] = useState<HomeRoute>('home');
  return (
    <ClientShell
      route={route}
      onSelect={setRoute}
      sidebar={window.sidebar}
      trafficLights={process.platform === 'darwin'}
    >
      {route === 'home' ? (
        <CompactDashboard title="Home">
          <Text tone="secondary">Select Cameras to open the fixture.</Text>
        </CompactDashboard>
      ) : (
        <CompactDashboard title="Camera reopening">
          <CameraSection
            hub={fixture.url}
            cameras={[{ id: camera, name: 'Fixture camera', available: true }]}
            streams={streams}
          />
        </CompactDashboard>
      )}
    </ClientShell>
  );
}

window.mount(
  <KgxUiProvider contentHost={HAUS_CONTENT_HOST} mode="dark">
    <CameraFixture />
  </KgxUiProvider>,
  async () => {
    fixture.allowRelease();
    await streams.close();
    await fixture.close();
  },
);

const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
const video = app.getByTestId(`stream-${camera}`);
const connecting = app.getByText('Connecting to the camera…');

/** In a window that is not on the screen an element has no bounds until it is drawn. */
async function painted(element: ReturnType<typeof app.getByTestId>) {
  await element.waitFor({ timeoutMs: 5000 });
  for (const deadline = performance.now() + 5000; ; await delay(50)) {
    window.renderer.captureScreenshot(join(directory, 'opened.png'));
    try {
      return await element.bounds();
    } catch (error) {
      if (performance.now() > deadline) throw error;
    }
  }
}

async function openCamera() {
  const cameras = app.getByTestId('sidebar-cameras');
  await painted(cameras);
  await cameras.click();
  const tile = app.getByTestId(`camera-${camera}-details`);
  await painted(tile);
  await tile.click();
  const bounds = await painted(video);
  assert(bounds.x > sidebarWidths.expanded && bounds.width > 0 && bounds.height > 0);
}

async function capturePlayback(name: string) {
  const deadline = performance.now() + 10_000;
  const reconnecting = app.getByText('Reconnecting to the camera…');
  while ((await connecting.count()) || (await reconnecting.count())) {
    assert(performance.now() < deadline, 'The camera did not start playing.');
    await delay(50);
  }
  const stopped = app.getByText('Live playback stopped.');
  assert.equal(await stopped.count(), 0, 'Playback stopped before capture.');
  await captureMovingFrames(
    window.renderer,
    join(directory, `${name}.png`),
    join(directory, `${name}-next.png`),
    async () => {
      assert.equal(await stopped.count(), 0, 'Playback stopped during capture.');
    },
  );
}

let exit = 0;
try {
  await openCamera();
  await capturePlayback('before-reopen');
  await app.getByTestId('sidebar-home').click();
  await app.getByText('Select Cameras to open the fixture.').waitFor({ timeoutMs: 5000 });
  await Promise.race([
    fixture.firstRelease,
    delay(4000, undefined, { ref: false }).then(() => {
      throw new Error('Leaving the route did not release the old camera lease.');
    }),
  ]);
  await openCamera();
  await connecting.waitFor({ timeoutMs: 5000 });
  await delay(200);
  assert.equal(fixture.activationRequests(), 1, 'The new view tried to warm too early.');
  fixture.allowRelease();
  await capturePlayback('after-reopen');
  assert.equal(fixture.activationRequests(), 2);
  console.log('Camera playback reopened after the previous lease was released.');

  if (process.platform === 'darwin') await closeMacFixtureWindow(title);
  else await window.close();
  assert.equal(await closed.promise, 0);
  assert(fixture.verified(), 'Expected one warm owner at a time and both leases released.');
  console.log('Desktop shutdown released its camera stream.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The GPUIX camera reopen check failed.');
  exit = 1;
} finally {
  await window.close();
  process.exit(exit);
}
