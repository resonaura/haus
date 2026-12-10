/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as React from 'react';
import sharp from 'sharp';
import { App, InProcessBackend, liveRendererAsTest } from '@kgx/react/automation';
import { HAUS_CONTENT_HOST } from '@haus/ui/gpui';
import { Box, KgxUiProvider, Row } from '@kgx/ui';
import { px } from '@kgx/ir';
import { LiveCameraThumbnail } from '@haus/client/camera';
import { GpuiWindow } from '../../../../src/gpui/window.js';

const root = mkdtempSync(join(tmpdir(), 'haus-preview-check-'));
const imagePath = join(root, 'fixture.png');
await sharp({ create: { width: 64, height: 48, channels: 4, background: '#22aa66' } })
  .png()
  .toFile(imagePath);
const capturedAt = Date.now() - 5_000;
const requests: { id: string; cached: boolean }[] = [];
const observations = new Map<string, { offline?: boolean; snapshots: number[] }>();
const items = ['offline', 'stale', 'fresh'] as const;
for (const id of items) observations.set(id, { snapshots: [] });
const done = Promise.withResolvers<number>();
const window = new GpuiWindow(
  { title: 'Camera cache fixture', width: 900, height: 260 },
  done.resolve,
);
window.mount(
  <KgxUiProvider contentHost={HAUS_CONTENT_HOST} mode="dark">
    <Row gapPx={16} paddingPx={16}>
      {items.map((id, index) => (
        <Box key={id} id={`preview-${id}`} style={{ layout: { width: px(260), height: px(160) } }}>
          <LiveCameraThumbnail
            cameraId={`camera.${id}`}
            name={id}
            index={index}
            available={id !== 'offline'}
            fetchSnapshot={async (cameraId, cached = false) => {
              requests.push({ id: cameraId, cached });
              return {
                image: imagePath,
                receivedAt: Date.now(),
                capturedAt,
                fresh: id === 'fresh',
              };
            }}
            onOfflineChange={(offline) => {
              const state = observations.get(id);
              if (state) state.offline = offline;
            }}
            onSnapshotLoaded={(at) => observations.get(id)?.snapshots.push(at)}
          />
        </Box>
      ))}
    </Row>
  </KgxUiProvider>,
  async () => {},
);
const app = new App(new InProcessBackend(liveRendererAsTest(window.renderer)));
try {
  await app.getByTestId('preview-fresh').waitFor({ timeoutMs: 5_000 });
  await delay(1_200);
  assert.deepEqual(
    requests.filter(({ id }) => id === 'camera.offline'),
    [{ id: 'camera.offline', cached: true }],
  );
  assert.equal(observations.get('offline')?.offline, true);
  assert.equal(observations.get('stale')?.offline, true);
  assert.deepEqual(observations.get('stale')?.snapshots, []);
  assert.deepEqual(observations.get('fresh')?.snapshots, [capturedAt]);
  const screenshot = join(root, 'preview.png');
  window.renderer.captureScreenshot(screenshot);
  const { data, info } = await sharp(screenshot)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const ratio = info.width / 900;
  for (const id of items) {
    const bounds = await app.getByTestId(`preview-${id}`).bounds();
    const offset =
      (Math.round((bounds.y + bounds.height / 2) * ratio) * info.width +
        Math.round((bounds.x + bounds.width / 2) * ratio)) *
      4;
    const pixel = data.subarray(offset, offset + 4);
    assert(
      Math.abs(pixel[0] - 34) < 15 && Math.abs(pixel[1] - 170) < 15,
      `${id}: cached picture is missing (${Array.from(pixel)})`,
    );
  }
  console.log(
    JSON.stringify({
      pass: true,
      offlinePicture: true,
      cachedOnly: true,
      staleNotReportedFresh: true,
      originalCaptureTime: true,
    }),
  );
} finally {
  await window.close();
  rmSync(root, { recursive: true, force: true });
}
process.exit(await done.promise);
