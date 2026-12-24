/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { App, InProcessBackend, liveRendererAsTest } from '@kgx/react/automation';
import { MediaRuntime } from '@haus/media/pipeline';
import { CompactDashboard, sidebarWidths, type HomeRoute } from '@haus/ui/components';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { colorToken, pct, px, SolidMaterial } from '@kgx/ir';
import { KgxUiProvider, Text, VideoSurface } from '@kgx/ui';
import { useState } from 'react';
import { ClientShell } from '@haus/client/home';
import { HostCameraStreams } from '@haus/host/camera/streams';
import { GpuiWindow } from '../../src/gpui/window.js';
import { captureMovingFrames } from './capture.js';
import { closeMacFixtureWindow } from './close.js';
import { camera, makeCameraVideo, openCameraFixture } from './fixture.js';

const [given, output] = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
const input = given ?? (await makeCameraVideo());
const recover = process.argv.includes('--recover');
const directory = resolve(output ?? '/tmp/haus-camera-video-check');
await mkdir(directory, { recursive: true });
const fixture = await openCameraFixture(resolve(input), { stallFirst: recover });

const title = 'Haus · HLS playback';
const closed = Promise.withResolvers<number>();
const window = new GpuiWindow(
  {
    title,
    width: 700,
    height: 450,
    focus: false,
    windowBackground: process.platform === 'darwin' ? 'transparent' : 'opaque',
  },
  closed.resolve,
);
const streams = new HostCameraStreams(new MediaRuntime(), fixture.viewer);
const firstFrame = Promise.withResolvers<void>();
const recoveredFrame = Promise.withResolvers<void>();
const statuses: string[] = [];
let stoppedBeforeCapture = false;
const videoHeight = 360;

function VideoFixture() {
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
        <CompactDashboard title="HLS playback">
          <VideoSurface
            id="fixture-video"
            frameSource={(signal) =>
              streams.open(fixture.url, camera, signal, (status) => {
                statuses.push(status);
                if (status === 'playing' && statuses.includes('reconnecting'))
                  recoveredFrame.resolve();
              })
            }
            style={{
              layout: { width: pct(100), height: px(videoHeight) },
              material: new SolidMaterial(colorToken('surface')),
            }}
            onPlaying={() => firstFrame.resolve()}
            onEnded={() => {
              stoppedBeforeCapture = true;
            }}
            onError={() => {
              stoppedBeforeCapture = true;
              firstFrame.reject(new Error('GPUIX could not paint the HLS fixture.'));
            }}
          />
        </CompactDashboard>
      )}
    </ClientShell>
  );
}

window.mount(
  <KgxUiProvider contentHost={HAUS_CONTENT_HOST} mode="dark">
    <VideoFixture />
  </KgxUiProvider>,
  async () => {
    await streams.close();
    await fixture.close();
  },
);

let exit = 0;
try {
  const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
  const cameras = app.getByTestId('sidebar-cameras');
  await cameras.waitFor({ timeoutMs: 5000 });
  await cameras.click();
  const video = app.getByTestId('fixture-video');
  await video.waitFor({ timeoutMs: 5000 });
  // A window that is not on the screen has no bounds until it is drawn.
  window.renderer.captureScreenshot(join(directory, 'opened.png'));
  const bounds = await video.bounds();
  assert(bounds.x > sidebarWidths.expanded && bounds.width > 0 && bounds.height > 0);
  await Promise.race([
    firstFrame.promise,
    delay(12_000).then(() => {
      throw new Error('Timed out waiting for an HLS frame.');
    }),
  ]);
  const assertPlaying = () => assert(!stoppedBeforeCapture, 'Playback stopped during capture.');
  await captureMovingFrames(
    window.renderer,
    join(directory, 'first.png'),
    join(directory, 'second.png'),
    assertPlaying,
  );
  console.log(`Captured changing HLS frames in ${directory}`);
  if (recover) {
    await Promise.race([
      recoveredFrame.promise,
      delay(16_000).then(() => {
        throw new Error('The stalled camera stream did not recover.');
      }),
    ]);
    assert.deepEqual(statuses, ['playing', 'reconnecting', 'playing']);
    await captureMovingFrames(
      window.renderer,
      join(directory, 'recovered-first.png'),
      join(directory, 'recovered-second.png'),
      assertPlaying,
    );
    console.log('A stalled HLS stream recovered in the same window.');
  }
  if (process.platform === 'darwin') await closeMacFixtureWindow(title);
  else await window.close();
  const code = await Promise.race([
    closed.promise,
    delay(10_000).then(() => {
      throw new Error('The desktop shutdown did not finish.');
    }),
  ]);
  assert.equal(code, 0);
  assert(
    fixture.verified(),
    'The requested playback did not release its authenticated warm lease.',
  );
  console.log('Desktop shutdown released its camera stream.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'The live GPUIX video check failed.');
  exit = 1;
} finally {
  await window.close();
  process.exit(exit);
}
