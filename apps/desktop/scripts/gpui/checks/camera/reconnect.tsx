/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { App, InProcessBackend, liveRendererAsTest } from '@gpuix/react/automation';
import { HausUiProvider } from '@haus/ui/primitives';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { GpuiWindow } from '../../../../src/gpui/window.js';
import { ReconnectFixture, reconnectFixture } from '../../../checks/reconnect-fixture.js';
const output = process.argv[2] ?? '/tmp/haus-reconnect-native';
await mkdir(output, { recursive: true });
const window = new GpuiWindow(
  { title: 'Haus · Shared camera reconnect fixture', width: 800, height: 640 },
  () => {},
);
window.mount(
  <HausUiProvider mode="dark" contentHost={GPUIX_CONTENT_HOST}>
    <ReconnectFixture />
  </HausUiProvider>,
);
const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
async function until(check: () => boolean) {
  const deadline = performance.now() + 5000;
  while (!check()) {
    assert(performance.now() < deadline, 'Reconnect fixture did not settle');
    await delay(25);
  }
}
try {
  await app.getByTestId('camera-reconnect-qr').waitFor({ timeoutMs: 5000 });
  const offline = await app.getByTestId('camera-offline-panel').bounds();
  assert(
    Math.abs(offline.x + offline.width / 2 - 400) < 4,
    'Offline panel is not horizontally centered',
  );
  assert(
    Math.abs(offline.y + offline.height / 2 - 320) < 4,
    'Offline panel is not vertically centered',
  );
  await app.getByTestId('camera-reconnect-qr').click();
  const qr = app.getByTestId('camera-account-qr');
  await qr.waitFor({ timeoutMs: 5000 });
  await delay(400);
  const bounds = await qr.bounds(),
    content = await app.getByTestId('camera-reconnect-content').bounds();
  assert(
    Math.abs(content.x + content.width / 2 - 400) < 4,
    'Reconnect dialog is not horizontally centered',
  );
  assert(
    bounds.x >= 16 &&
      bounds.y >= 16 &&
      bounds.x + bounds.width <= 784 &&
      bounds.y + bounds.height <= 624,
    'QR is outside the viewport',
  );
  const file = `${output}/reconnect.png`;
  window.renderer.captureScreenshot(file);
  const metadata = await sharp(file).metadata();
  assert(metadata.width);
  const scale = metadata.width / 800;
  const region = sharp(file).extract({
    left: Math.round(bounds.x * scale),
    top: Math.round(bounds.y * scale),
    width: Math.round(bounds.width * scale),
    height: Math.round(bounds.height * scale),
  });
  await region.clone().png().toFile(`${output}/qr.png`);
  const { data, info } = await region.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const quiet =
    (Math.round(info.height * 0.02) * info.width + Math.floor(info.width / 2)) * info.channels;
  assert(data[quiet] > 220, 'QR quiet zone must be white, not inherited icon tint');
  let black = 0,
    white = 0;
  for (let at = 0; at < data.length; at += info.channels) {
    if (data[at] < 40) black++;
    if (data[at] > 220) white++;
  }
  assert(
    black / (info.width * info.height) > 0.15 && white / (info.width * info.height) > 0.3,
    'QR lost black/white contrast',
  );
  await app.getByTestId('dialog-close').click();
  await delay(250);
  const closedAt = reconnectFixture.calls.length;
  await delay(2200);
  assert.equal(reconnectFixture.calls.length, closedAt, 'Closed dialog continued polling');
  await app.getByTestId('camera-reconnect-qr').click();
  await qr.waitFor({ timeoutMs: 5000 });
  reconnectFixture.confirmed = true;
  await until(() => reconnectFixture.retries === 1);
  await delay(300);
  console.log(
    `PASS shared native centered reconnect, readable QR, close cancellation and confirmed reconnect. ${output}`,
  );
} finally {
  await window.close();
}
process.exit(0);
