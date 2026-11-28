/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { useState } from 'react';
import sharp from 'sharp';
import { App, InProcessBackend, liveRendererAsTest } from '@gpuix/react/automation';
import { cameraControls } from '@haus/ha/view/controls/camera';
import { CameraHomeKitActions, CameraMetadata, CameraRelatedControls } from '@haus/ui/components';
import { HausUiProvider, Stack } from '@haus/ui/primitives';
import { GPUIX_CONTENT_HOST } from '@haus/ui/gpui';
import { px } from '@haus/ui/ir';
import { GpuiWindow } from '../../../../src/gpui/window.js';
import { encodeHomeKitQr } from '../../../../src/shared/qr.js';

const output = process.argv[2] ?? '/tmp/haus-camera-settings-p37';
await mkdir(output, { recursive: true });
const width = 480;
const window = new GpuiWindow(
  { title: 'Haus · Camera settings fixture', width, height: 760 },
  () => undefined,
);
const commands: { id: string; intent: string; value?: unknown }[] = [];
async function until(check: () => boolean) {
  const deadline = performance.now() + 3000;
  while (!check()) {
    assert(performance.now() < deadline, 'Camera settings interaction did not settle');
    await delay(16);
  }
}
let show: ((value: 'pairing' | 'controls' | 'metadata') => void) | undefined;
function Fixture() {
  const [view, setView] = useState<'pairing' | 'controls' | 'metadata'>('pairing');
  show = setView;
  return (
    <Stack
      style={{
        layout: {
          width: px(350),
          minWidth: px(0),
          padding: { top: px(20), left: px(20), right: px(20) },
        },
      }}
    >
      {view === 'pairing' ? (
        <CameraHomeKitActions
          paired={false}
          code="031-45-154"
          qr={encodeHomeKitQr('X-HM://00718SP1QHAUS')}
          pending={false}
          processor="auto"
          processorOptions={[
            { value: 'auto', label: 'NVR automatically · follow Live priorities' },
          ]}
          onChangeProcessor={() => undefined}
          onStopPairing={() => commands.push({ id: 'pairing', intent: 'stop' })}
        />
      ) : view === 'controls' ? (
        <CameraRelatedControls
          items={cameraControls('camera.fixture', 'Fixture Camera', [
            {
              entity_id: 'number.volume',
              state: '50',
              attributes: {
                friendly_name: 'Fixture Camera System Volume',
                min: 0,
                max: 100,
                step: 5,
                unit_of_measurement: '%',
              },
              last_changed: '2026-11-28T00:00:00Z',
            },
            {
              entity_id: 'switch.detection',
              state: 'on',
              attributes: { friendly_name: 'Fixture Camera AI Detection' },
              last_changed: '2026-11-28T00:00:00Z',
            },
          ])}
          onAction={(id, intent, value) => commands.push({ id, intent, value })}
        />
      ) : (
        <CameraMetadata
          rows={[
            {
              label: 'Haus ID',
              value: 'camera::guinea-pigs:guinea-pigs-camera:primary-video-endpoint',
              mono: true,
            },
          ]}
        />
      )}
    </Stack>
  );
}
window.mount(
  <HausUiProvider mode="dark" contentHost={GPUIX_CONTENT_HOST}>
    <Fixture />
  </HausUiProvider>,
);
try {
  const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
  const qr = app.getByTestId('camera-homekit-qr');
  await qr.waitFor({ timeoutMs: 5000 });
  await delay(600);
  const qrBounds = await qr.bounds();
  const selectBounds = await app.getByTestId('camera-homekit-processor').bounds();
  assert(selectBounds.height <= 32, `Oversized processor selector: ${selectBounds.height}`);
  assert(selectBounds.width <= 310, `Processor selector overflow: ${selectBounds.width}`);
  const screenshot = `${output}/pairing.png`;
  window.renderer.captureScreenshot(screenshot);
  const metadata = await sharp(screenshot).metadata();
  assert(metadata.width);
  const scale = metadata.width / width;
  const pixels = await sharp(screenshot)
    .extract({
      left: Math.round(qrBounds.x * scale),
      top: Math.round(qrBounds.y * scale),
      width: Math.round(qrBounds.width * scale),
      height: Math.round(qrBounds.height * scale),
    })
    .greyscale()
    .removeAlpha()
    .raw()
    .toBuffer();
  const black = pixels.filter((v) => v < 50).length / pixels.length;
  const white = pixels.filter((v) => v > 220).length / pixels.length;
  assert(black > 0.15 && white > 0.4, `QR lost contrast: black=${black}, white=${white}`);
  await app.getByTestId('camera-homekit-stop-pair').click();
  await until(() => commands.length > 0);
  assert.deepEqual(commands.pop(), { id: 'pairing', intent: 'stop' });
  assert(show);
  show('controls');
  const slider = app.getByTestId('camera-number.volume-input');
  await slider.waitFor({ timeoutMs: 3000 });
  const bounds = await slider.bounds();
  assert(bounds.height <= 20, `Oversized default slider: ${bounds.height}`);
  const switchBounds = await app.getByTestId('camera-switch.detection').bounds();
  const switchThumb = await app.getByTestId('camera-switch.detection-thumb').bounds();
  const sliderThumb = await app.getByTestId('camera-number.volume-thumb').bounds();
  assert.equal(bounds.height, switchBounds.height, 'Slider and switch track heights differ');
  assert.equal(sliderThumb.width, switchThumb.width, 'Slider and switch thumb widths differ');
  assert.equal(sliderThumb.height, switchThumb.height, 'Slider and switch thumb heights differ');
  await app.mouse.click({ x: bounds.x + bounds.width * 0.75, y: bounds.y + bounds.height / 2 });
  await until(() => commands.some((command) => command.id === 'number.volume'));
  assert(
    commands.some(
      (command) =>
        command.id === 'number.volume' &&
        command.intent === 'value' &&
        typeof command.value === 'number',
    ),
  );
  window.renderer.captureScreenshot(`${output}/controls.png`);
  show('metadata');
  await app.getByText('About this camera').waitFor({ timeoutMs: 3000 });
  await delay(120);
  const identifier = await app
    .getByText('camera::guinea-pigs:guinea-pigs-camera:primary-video-endpoint')
    .bounds();
  assert(
    identifier.width <= 282 && identifier.height > 20,
    'Long identifier did not wrap within the camera card.',
  );
  window.renderer.captureScreenshot(`${output}/metadata.png`);
  console.log(
    `PASS native camera QR contrast, compact select/slider, real number command and wrapped ID. Captures: ${output}`,
  );
} finally {
  await window.close();
}
process.exit(0);
